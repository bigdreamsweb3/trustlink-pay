use super::crypto::{self, Hashes, Point, Result, Scalar};
use super::memo;
use super::state::{Candidate, Head, Opening, OpeningRecord, Route, Snapshots};
use super::{PrepError, Prepared};
use ark_ff::Zero;
use rand::RngCore;
use serde::Deserialize;
use serde_json::json;

const NOTE_DOMAIN: &str = "1880519585075378862971854540099064911735248433";
const FUNDED_LEAF_DOMAIN: &str = "7345779629200698683464734587914033020491313";
const NULLIFIER_DOMAIN: &str = "2067653150050877929286087838257825941301032058674988668465";
const AMOUNT_DOMAIN: &str = "1880519585059740412114005250091737410720192050";
const AUTHORIZATION_DOMAIN: &[u8] = b"TSN_GPRU_TCAP_CREDIT_PRIVATE_V2\0";
const PUBLIC_INPUTS: [&str; 13] = [
    "oldGlobalRoot",
    "newGlobalRoot",
    "memoCommitment",
    "actionCommitment",
    "nullifier",
    "tipRouteRoot",
    "successorPortfolioRoot",
    "successorBalanceX",
    "successorBalanceY",
    "encryptedBlindingDelta",
    "deltaEphemeralPublicX",
    "deltaEphemeralPublicY",
    "fundingRoot",
];

/// Chain context is supplied by the authenticated Node after verifying the
/// original wallet-signed deposit and resolving the reserve and route.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Inputs {
    route: Route,
    recipient_hash: String,
    funding_note: FundingNote,
    funding_root: String,
    funding_count: usize,
    funding_root_account: String,
    commitment_root: String,
    previous_tcap_root: String,
    tip_root: String,
    root_sequence: String,
    slot: String,
    ttl_slots: u64,
    deposit_amount_base_units: String,
    token_id: u32,
    accounting_epoch: String,
    tcap_config: String,
    asset_entry: String,
    reserve_state: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FundingNote {
    version: u8,
    secret: String,
    blinding: String,
    commitment: String,
}

impl Inputs {
    fn authorization_digest(
        &self,
        sequence: u64,
        slot: u64,
        expiry: u64,
        amount_commitment: Scalar,
        nullifier: Scalar,
    ) -> Result<[u8; 32]> {
        Ok(crypto::sha(&[
            AUTHORIZATION_DOMAIN,
            &crypto::pubkey(&self.commitment_root)?,
            &crypto::field_bytes(crypto::hex_field(&self.previous_tcap_root)?),
            &sequence.to_le_bytes(),
            &slot.to_le_bytes(),
            &expiry.to_le_bytes(),
            &crypto::field_bytes(amount_commitment),
            &self.token_id.to_le_bytes(),
            &crypto::field_bytes(nullifier),
            &crypto::field_bytes(crypto::hex_field(&self.funding_root)?),
            &crypto::pubkey(&self.accounting_epoch)?,
            &crypto::pubkey(&self.funding_root_account)?,
        ]))
    }
}

fn funded_leaf(
    commitment: Scalar,
    token_id: u32,
    amount: u64,
    hashes: &mut Hashes,
) -> Result<Scalar> {
    hashes.hash(&[
        crypto::constant(FUNDED_LEAF_DOMAIN),
        commitment,
        token_id.into(),
        amount.into(),
    ])
}

fn decimal_path(path: Vec<Scalar>) -> Vec<String> {
    path.into_iter().map(crypto::scalar_text).collect()
}

pub(super) fn prepare(
    input: Inputs,
    snapshots: &Snapshots,
    rng: &mut impl RngCore,
) -> Result<Prepared> {
    let field = crypto::hex_field;
    let text = crypto::scalar_text;
    let hex = crypto::scalar_hex;
    let old_root = field(&input.previous_tcap_root)?;
    let slot = crypto::exact_u64(&input.slot)?;
    let amount = crypto::exact_u64(&input.deposit_amount_base_units)?;
    let sequence = crypto::exact_u64(&input.root_sequence)?
        .checked_add(1)
        .ok_or(PrepError::Invalid)?;
    let expiry = slot
        .checked_add(input.ttl_slots)
        .ok_or(PrepError::Invalid)?;
    let token = input.token_id;
    let note = &input.funding_note;
    if input.recipient_hash != input.route.owner_pubkey_hash
        || slot == 0
        || !(1..=10_000).contains(&input.ttl_slots)
        || token == 0
        || amount == 0
        || note.version != 1
    {
        return Err(PrepError::Invalid);
    }
    for account in [&input.tcap_config, &input.asset_entry, &input.reserve_state] {
        crypto::pubkey(account)?;
    }

    let mut hashes = Hashes::new()?;
    let secret = field(&note.secret)?;
    let funding_blinding = field(&note.blinding)?;
    let commitment = field(&note.commitment)?;
    if secret.is_zero()
        || commitment.is_zero()
        || hashes.hash(&[crypto::constant(NOTE_DOMAIN), secret, funding_blinding])? != commitment
    {
        return Err(PrepError::Invalid);
    }
    let nullifier = hashes.hash(&[crypto::constant(NULLIFIER_DOMAIN), secret])?;
    if nullifier.is_zero() {
        return Err(PrepError::Invalid);
    }
    let (funding, funding_leaves) =
        snapshots.funding(&input.funding_root, input.funding_count, &mut hashes)?;
    let funded_leaf = funded_leaf(commitment, token, amount, &mut hashes)?;
    let funding_index = funding_leaves
        .iter()
        .position(|&leaf| leaf == funded_leaf)
        .ok_or(PrepError::Invalid)? as u128;

    let route = input.route.fields()?;
    let route_leaf = route.leaf(&mut hashes)?;
    let (tip, tip_leaves) = snapshots.tip(&input.tip_root, &mut hashes)?;
    let mut route_indices = tip_leaves
        .iter()
        .enumerate()
        .filter(|(_, leaf)| **leaf == route_leaf);
    let (tip_index, _) = route_indices.next().ok_or(PrepError::Invalid)?;
    if route_indices.next().is_some() {
        return Err(PrepError::Invalid);
    }

    let mut state = snapshots.state(&input.previous_tcap_root)?;
    let (mut heads, mut spends) = state.trees(old_root, &mut hashes)?;
    let nullifier_leaf = hashes.hash(&[nullifier])?;
    let nullifier_index = crypto::index(nullifier_leaf);
    let head_index = crypto::index(route.key);
    let head_key = hex(route.key);
    if nullifier_leaf.is_zero()
        || spends.get(nullifier_index).is_some()
        || (!state.heads.contains_key(&head_key) && heads.get(head_index).is_some())
    {
        return Err(PrepError::Invalid);
    }
    let mut head = state.heads.remove(&head_key).unwrap_or_else(Head::empty);
    let prior_sequence = crypto::exact_u64(&head.sequence)?;
    let next_sequence = prior_sequence.checked_add(1).ok_or(PrepError::Invalid)?;
    let previous_memo = field(&head.memo_commitment)?;
    let previous_action = field(&head.action_commitment)?;
    let point = head.point(token)?;
    let predecessor = point.unwrap_or_else(Point::identity);
    let mut portfolio = head.portfolio_tree(&mut hashes)?;
    let previous_portfolio = portfolio.root;
    let portfolio_path = portfolio.siblings(token.into());
    let account_path = heads.siblings(head_index);
    let nullifier_path = spends.siblings(nullifier_index);

    let amount_blinding = crypto::random_field(rng)?;
    let amount_commitment = hashes.hash(&[
        crypto::constant(AMOUNT_DOMAIN),
        token.into(),
        amount.into(),
        amount_blinding,
        nullifier,
    ])?;
    let digest =
        input.authorization_digest(sequence, slot, expiry, amount_commitment, nullifier)?;
    let authorization = crypto::reduce(&digest);
    let action = hashes.hash(&[
        1u64.into(),
        token.into(),
        amount_commitment,
        authorization,
        nullifier,
    ])?;
    if authorization.is_zero() || action.is_zero() || amount_commitment.is_zero() {
        return Err(PrepError::Invalid);
    }
    let delta = crypto::sample(rng, &crypto::SUBORDER)?;
    let cipher = crypto::encrypt_delta(route.scan, delta, rng)?;
    let successor = predecessor.increment(amount, delta)?;
    let token_leaf = hashes.hash(&[token.into(), successor.x, successor.y])?;
    portfolio.insert(token.into(), token_leaf, &mut hashes)?;
    let record = json!({
        "version": 2, "recordType": "tsn-gpru-balance-action-v2", "sequence": next_sequence.to_string(),
        "previousMemoCommitment": head.memo_commitment, "actionCommitment": hex(action),
        "authorizationCommitment": hex(authorization), "nullifier": hex(nullifier), "actionKind": 1,
        "tokenId": token, "amountBaseUnits": amount.to_string(), "amountBlinding": hex(amount_blinding),
        "amountCommitment": hex(amount_commitment),
    });
    let memo = memo::credit(
        record,
        [
            portfolio.root,
            successor.x,
            successor.y,
            action,
            cipher.encrypted,
            cipher.public.x,
            cipher.public.y,
        ],
        route.record_key,
        rng,
    )?;
    // Fixed portion of the canonical two-signature Solana v1 credit wire.
    const FIXED_WIRE_BYTES: usize = 42 + 18 * 32 + 2 * 4 + 2 * 4 + 16 + 1 + 905 + 2 * 64;
    if memo.commitment.is_zero() || memo.payload.len() + FIXED_WIRE_BYTES > 4096 {
        return Err(PrepError::Invalid);
    }

    let next_head = hashes.hash(&[
        route.key,
        next_sequence.into(),
        memo.commitment,
        action,
        portfolio.root,
    ])?;
    heads.insert(head_index, next_head, &mut hashes)?;
    spends.insert(nullifier_index, nullifier_leaf, &mut hashes)?;
    let new_root = hashes.hash(&[heads.root, spends.root])?;
    if new_root == old_root {
        return Err(PrepError::Invalid);
    }
    head.sequence = next_sequence.to_string();
    head.memo_commitment = hex(memo.commitment);
    head.action_commitment = hex(action);
    head.portfolio.insert(token.to_string(), successor.into());
    state.heads.insert(head_key, head);
    state.nullifiers.push(hex(nullifier));

    let public_fields = [
        old_root,
        new_root,
        memo.commitment,
        action,
        nullifier,
        tip.root,
        portfolio.root,
        successor.x,
        successor.y,
        cipher.encrypted,
        cipher.public.x,
        cipher.public.y,
        funding.root,
    ];
    let mut witness = json!({
        "fundingIndex": funding_index.to_string(), "fundingSiblings": decimal_path(funding.siblings(funding_index)),
        "fundingSecret": text(secret), "fundingBlinding": text(funding_blinding),
        "tipLookupCommitment": text(route.lookup), "routeKeyCommitment": text(route.key), "routePolicyCommitment": text(route.policy),
        "balanceScanPublicX": text(route.scan.x), "balanceScanPublicY": text(route.scan.y),
        "tipRouteIndex": tip_index.to_string(), "tipSiblings": decimal_path(tip.siblings(tip_index as u128)),
        "accountPathKey": text(route.key), "priorSequence": prior_sequence.to_string(),
        "predecessorMemoCommitment": text(previous_memo), "predecessorActionCommitment": text(previous_action),
        "predecessorPortfolioRoot": text(previous_portfolio), "accountSiblings": decimal_path(account_path),
        "isFirstToken": u8::from(point.is_none()).to_string(), "predecessorBalanceX": text(predecessor.x),
        "predecessorBalanceY": text(predecessor.y), "portfolioSiblings": decimal_path(portfolio_path),
        "nullifierSiblings": decimal_path(nullifier_path), "amountBlinding": text(amount_blinding), "amountCommitment": text(amount_commitment),
        "actionKind": "1", "assetId": token.to_string(), "amount": amount.to_string(), "authorizationCommitment": text(authorization),
        "balanceBlindingDelta": text(delta), "balanceBlindingCarry": "0", "deltaEphemeralScalar": text(cipher.scalar),
        "sharedXReduction": text(cipher.reduction), "sharedXCarry": text(cipher.shared_carry),
        "encryptedDeltaCarry": text(cipher.encrypted_carry), "predecessorBalance": "0", "predecessorBlinding": "0",
        "successorBalance": "0", "successorBlinding": "0",
    });
    for (name, value) in PUBLIC_INPUTS.into_iter().zip(public_fields) {
        witness[name] = json!(text(value));
    }

    let mut transition = memo.extra;
    transition.as_object_mut().expect("Memo metadata object").extend(
        json!({
            "commitmentRoot": input.commitment_root, "previousTcapRoot": input.previous_tcap_root,
            "tcapRootSequence": sequence.to_string(), "tokenId": token, "amountCommitment": hex(amount_commitment),
            "accountingEpoch": input.accounting_epoch, "nullifier": hex(nullifier), "validAfterSlot": slot.to_string(),
            "expiresAtSlot": expiry.to_string(), "tcapConfig": input.tcap_config, "assetEntry": input.asset_entry,
            "reserveState": input.reserve_state, "fundingRootAccount": input.funding_root_account,
            "authorizationDigest": hex::encode(digest), "actionCommitment": hex(action),
        }).as_object().expect("credit transition object").clone(),
    );
    let opening = Opening {
        commitment: hex(amount_commitment),
        record: OpeningRecord {
            version: 2,
            token_id: token,
            amount: amount.to_string(),
            blinding: text(amount_blinding),
            nullifier: hex(nullifier),
        },
    };
    Ok(Prepared {
        public_inputs: public_fields.map(hex).into(),
        memo_commitments: vec![hex(memo.commitment)],
        transition,
        witness,
        candidate: Some(Candidate {
            root: hex(new_root),
            state,
        }),
        opening: Some(opening),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preparation::application::state::{Sparse, State};
    use curve25519_dalek::{
        constants::RISTRETTO_BASEPOINT_COMPRESSED, ristretto::RistrettoPoint,
        scalar::Scalar as OwnerScalar,
    };
    use rand::{SeedableRng, rngs::StdRng};
    use serde_json::Value;
    use sha2::{Digest, Sha256};
    use sha3::Sha3_512;
    use std::{collections::BTreeMap, fs, path::Path};

    fn write_snapshot(directory: &Path, name: &str, root: &str, snapshot: &impl serde::Serialize) {
        fs::write(
            directory.join(format!("{name}-{root}.json")),
            serde_json::to_vec(snapshot).unwrap(),
        )
        .unwrap();
    }

    fn projected_funding(directory: &Path) -> (Value, Value) {
        let hex = crypto::scalar_hex;
        let mut hashes = Hashes::new().unwrap();
        let address = |n| bs58::encode([n; 32]).into_string();
        let owner_key = (OwnerScalar::from(13u64)
            * RistrettoPoint::hash_from_bytes::<Sha3_512>(
                RISTRETTO_BASEPOINT_COMPRESSED.as_bytes(),
            ))
        .compress()
        .to_bytes();
        let route = json!({
            "lookupCommitment": "a5".repeat(32), "ownerPubkeyHash": "08".repeat(32), "policyCommitment": "b6".repeat(32),
            "gpruElgamalPublicKey": hex::encode(owner_key),
            "gpruElgamalKeyCommitment": hex::encode(crypto::sha(&[b"TSN_GPRU_ELGAMAL_KEY_COMMITMENT_V1\0", &[1], &owner_key])),
            "gpruBalanceScanPublicKeyX": hex(crypto::BASE.x), "gpruBalanceScanPublicKeyY": hex(crypto::BASE.y),
        });
        let route_leaf = serde_json::from_value::<Route>(route.clone())
            .unwrap()
            .fields()
            .unwrap()
            .leaf(&mut hashes)
            .unwrap();
        let tip = Sparse::new(32, [(0, 7u64.into()), (1, route_leaf)].into(), &mut hashes).unwrap();
        let tip_root = hex(tip.root);
        write_snapshot(
            directory,
            "tip",
            &tip_root,
            &json!({"version":1,"leaves":["7", crypto::scalar_text(route_leaf)]}),
        );

        let mut note_and_leaf = |secret: u64, blinding: u64, amount| {
            let commitment = hashes
                .hash(&[
                    crypto::constant(NOTE_DOMAIN),
                    secret.into(),
                    blinding.into(),
                ])
                .unwrap();
            let leaf = funded_leaf(commitment, 7, amount, &mut hashes).unwrap();
            (
                json!({"version": 1, "secret": hex(secret.into()), "blinding": hex(blinding.into()), "commitment": hex(commitment)}),
                leaf,
            )
        };
        let (first_note, first_leaf) = note_and_leaf(10, 11, 250);
        let (second_note, second_leaf) = note_and_leaf(12, 13, 125);
        let funding =
            Sparse::new(32, [(0, first_leaf), (1, second_leaf)].into(), &mut hashes).unwrap();
        let funding_root = hex(funding.root);
        write_snapshot(
            directory,
            "funding",
            &funding_root,
            &json!({"version":1,"leaves":[crypto::scalar_text(first_leaf),crypto::scalar_text(second_leaf)]}),
        );

        let empty = Sparse::new(128, Default::default(), &mut hashes).unwrap();
        let old_root = hex(hashes.hash(&[empty.root, empty.root]).unwrap());
        write_snapshot(
            directory,
            "tcap",
            &old_root,
            &State {
                version: 1,
                heads: BTreeMap::new(),
                nullifiers: Vec::new(),
            },
        );
        let first = json!({
            "route": route, "recipientHash": route["ownerPubkeyHash"], "fundingNote": first_note,
            "fundingRoot": funding_root, "fundingCount": 2, "fundingRootAccount": address(1),
            "commitmentRoot": address(2), "previousTcapRoot": old_root, "tipRoot": tip_root, "rootSequence": "0", "slot": "100",
            "ttlSlots": 2000, "depositAmountBaseUnits": "250", "tokenId": 7, "accountingEpoch": address(3),
            "tcapConfig": address(4), "assetEntry": address(5), "reserveState": address(6),
        });
        let mut second = first.clone();
        second["fundingNote"] = second_note;
        second["depositAmountBaseUnits"] = json!("125");
        (first, second)
    }

    fn prepare_projection(input: Value, snapshots: &Snapshots, seed: u64) -> Result<Prepared> {
        prepare(
            serde_json::from_value(input).unwrap(),
            snapshots,
            &mut StdRng::seed_from_u64(seed),
        )
    }

    #[test]
    fn credit_binds_confirmed_funding_and_actual_memo_before_publishing() {
        let directory = tempfile::tempdir().unwrap();
        let snapshots = Snapshots::open(directory.path().to_path_buf()).unwrap();
        let (mut first, mut second) = projected_funding(directory.path());
        let result = prepare_projection(first.clone(), &snapshots, 84).unwrap();
        assert_eq!(result.witness["fundingIndex"], "0");
        assert_eq!(result.witness["tipRouteIndex"], "1");
        assert_eq!(result.witness["isFirstToken"], "1");
        assert_eq!(result.witness["amount"], "250");
        crate::engine::validate_public_inputs(&result.public_inputs).unwrap();
        for (name, value) in PUBLIC_INPUTS.into_iter().zip(&result.public_inputs) {
            assert_eq!(
                result.witness[name],
                crypto::scalar_text(crypto::hex_field(value).unwrap())
            );
        }
        let payload = result.transition["memoPayload"].as_str().unwrap();
        let digest = crypto::sha(&[payload.as_bytes()]);
        assert_eq!(result.transition["memoCommitment"], hex::encode(digest));
        assert_eq!(
            result.public_inputs[2],
            crypto::scalar_hex(crypto::reduce(&digest))
        );
        let expected_authorization = Sha256::digest(
            [
                b"TSN_GPRU_TCAP_CREDIT_PRIVATE_V2\0".to_vec(),
                [2u8; 32].to_vec(),
                hex::decode(first["previousTcapRoot"].as_str().unwrap()).unwrap(),
                1u64.to_le_bytes().to_vec(),
                100u64.to_le_bytes().to_vec(),
                2100u64.to_le_bytes().to_vec(),
                hex::decode(result.transition["amountCommitment"].as_str().unwrap()).unwrap(),
                7u32.to_le_bytes().to_vec(),
                hex::decode(result.transition["nullifier"].as_str().unwrap()).unwrap(),
                hex::decode(first["fundingRoot"].as_str().unwrap()).unwrap(),
                [3u8; 32].to_vec(),
                [1u8; 32].to_vec(),
            ]
            .concat(),
        );
        assert_eq!(
            result.transition["authorizationDigest"],
            hex::encode(expected_authorization)
        );
        let candidate = result.candidate.as_ref().unwrap();
        let opening = result.opening.as_ref().unwrap();
        assert!(snapshots.state(&candidate.root).is_err());
        assert!(snapshots.opening(&opening.commitment).is_err());
        snapshots.publish(Some(candidate), Some(opening)).unwrap();
        let stored = snapshots.opening(&opening.commitment).unwrap();
        assert_eq!(stored.amount, "250");
        assert_eq!(
            stored.nullifier,
            result.transition["nullifier"].as_str().unwrap()
        );
        for input in [&mut first, &mut second] {
            input["previousTcapRoot"] = json!(candidate.root);
            input["rootSequence"] = json!("1");
        }
        assert!(matches!(
            prepare_projection(first, &snapshots, 85),
            Err(PrepError::Invalid)
        ));
        let next = prepare_projection(second, &snapshots, 85).unwrap();
        assert_eq!(next.witness["isFirstToken"], "0");
        assert_eq!(next.witness["fundingIndex"], "1");
        assert_eq!(next.witness["priorSequence"], "1");
        assert_eq!(
            next.witness["predecessorMemoCommitment"],
            result.witness["memoCommitment"]
        );
    }

    #[test]
    fn credit_rejects_funding_and_route_substitutions() {
        let directory = tempfile::tempdir().unwrap();
        let snapshots = Snapshots::open(directory.path().to_path_buf()).unwrap();
        let (first, _) = projected_funding(directory.path());
        for (field, changed) in [
            ("recipientHash", json!("77".repeat(32))),
            ("depositAmountBaseUnits", json!("251")),
            ("fundingCount", json!(1)),
            ("ttlSlots", json!(10001)),
            ("tokenId", json!(8)),
        ] {
            let mut input = first.clone();
            input[field] = changed;
            assert!(
                matches!(
                    prepare_projection(input, &snapshots, 84),
                    Err(PrepError::Invalid)
                ),
                "{field}"
            );
        }
        let mut substituted = first;
        substituted["fundingNote"]["secret"] = json!(crypto::scalar_hex(999u64.into()));
        assert!(matches!(
            prepare_projection(substituted, &snapshots, 84),
            Err(PrepError::Invalid)
        ));
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[tokio::test]
    #[ignore = "requires retained development artifacts and Node.js"]
    async fn proves_prepared_credit_with_retained_artifacts() {
        let directory = tempfile::tempdir().unwrap();
        let snapshots = Snapshots::open(directory.path().to_path_buf()).unwrap();
        let (first, _) = projected_funding(directory.path());
        let prepared = prepare_projection(first, &snapshots, 84).unwrap();
        super::super::tests::verify_with_retained_artifacts(
            crate::workflows::Workflow::Credit,
            &prepared,
        )
        .await;
    }
}
