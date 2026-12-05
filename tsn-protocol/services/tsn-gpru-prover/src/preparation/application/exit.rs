use super::crypto::{self, Hashes, SUBORDER, Scalar, scalar_hex};
use super::debit::{balance_point, domain_display, route_index};
use super::state::{Candidate, Route, Snapshots};
use super::{PrepError, Prepared, Result, memo};
use ark_ff::Zero;
use curve25519_dalek::edwards::CompressedEdwardsY;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_APPROVAL_SECONDS: u64 = 240;
const MAX_TIMESTAMP: u64 = 253_402_300_799;
const MAX_EXECUTION_SLOTS: u64 = 2000;
const ASSOCIATED_TOKEN_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_PROGRAMS: [&str; 2] = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Inputs {
    context: ApprovalContext,
    approval: Signature,
    sender_tin: String,
    sender_route: Route,
    old_root: String,
    tip_root: String,
    root_sequence: u64,
    current_slot: u64,
    asset: Asset,
    expected_deployment_commitment: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApprovalContext {
    sender_tin: String,
    route_key_commitment: String,
    token_id: u32,
    token_mint_address: String,
    token_program: String,
    token_decimals: u8,
    amount_base_units: String,
    destination_owner: String,
    destination_token_account: String,
    owner_sequence: String,
    previous_memo_commitment: String,
    balance: String,
    blinding: String,
    deployment_commitment: String,
    nonce: String,
    valid_after_slot: String,
    expires_at_slot: String,
    expires_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Signature {
    owner_public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Asset {
    token_id: u32,
    token_mint_address: String,
    token_program: String,
    token_decimals: u8,
}

struct Terms {
    token: u32,
    amount: u64,
    balance: u128,
    blinding: Scalar,
    sequence: u64,
    previous_memo: Scalar,
    deployment: Scalar,
    nonce: Scalar,
    valid_after: u64,
    expires_at_slot: u64,
    expires_at: u64,
    destination: Scalar,
}

impl Inputs {
    pub(super) fn owner_expires_at(&self) -> Result<u64> {
        let expiry = crypto::exact_u64(&self.context.expires_at)?;
        if expiry == 0 || expiry > MAX_TIMESTAMP {
            return Err(PrepError::Invalid);
        }
        Ok(expiry)
    }

    fn terms(&self, now: u64) -> Result<Terms> {
        let context = &self.context;
        if context.sender_tin != self.sender_tin
            || context.sender_tin.len() != 10
            || !context
                .sender_tin
                .bytes()
                .all(|digit| digit.is_ascii_digit())
            || context.route_key_commitment != self.sender_route.key_commitment()
            || context.deployment_commitment != self.expected_deployment_commitment
            || context.token_id != self.asset.token_id
            || context.token_mint_address != self.asset.token_mint_address
            || context.token_program != self.asset.token_program
            || context.token_decimals != self.asset.token_decimals
            || !TOKEN_PROGRAMS.contains(&context.token_program.as_str())
            || context.token_id == 0
            || context.token_decimals > 18
        {
            return Err(PrepError::Invalid);
        }
        let mint = crypto::pubkey(&context.token_mint_address)?;
        let program = crypto::pubkey(&context.token_program)?;
        let owner = crypto::pubkey(&context.destination_owner)?;
        let account = crypto::pubkey(&context.destination_token_account)?;
        if owner == [0; 32] || account != associated_token_address(&owner, &program, &mint)? {
            return Err(PrepError::Invalid);
        }
        let destination = crypto::reduce(&crypto::sha(&[
            b"TSN_GPRU_TIN_EXIT_DESTINATION_V1\0",
            &program,
            &mint,
            &owner,
            &account,
        ]));
        let amount = crypto::exact_u64(&context.amount_base_units)?;
        let balance = context
            .balance
            .parse::<u128>()
            .map_err(|_| PrepError::Invalid)?;
        let blinding = crypto::decimal(&context.blinding)?;
        let sequence = crypto::exact_u64(&context.owner_sequence)?;
        let previous_memo = crypto::hex_field(&context.previous_memo_commitment)?;
        let deployment = crypto::hex_field(&context.deployment_commitment)?;
        let nonce = crypto::hex_field(&context.nonce)?;
        let valid_after = crypto::exact_u64(&context.valid_after_slot)?;
        let expires_at_slot = crypto::exact_u64(&context.expires_at_slot)?;
        let expires_at = self.owner_expires_at()?;
        if amount == 0
            || balance < u128::from(amount)
            || balance.to_string() != context.balance
            || crypto::bigint(blinding) >= *SUBORDER
            || sequence == 0
            || [previous_memo, deployment, nonce, destination]
                .iter()
                .any(Zero::is_zero)
            || !expires_at
                .checked_sub(now)
                .is_some_and(|remaining| (1..=MAX_APPROVAL_SECONDS).contains(&remaining))
            || !(valid_after..=expires_at_slot).contains(&self.current_slot)
            || expires_at_slot - valid_after > MAX_EXECUTION_SLOTS
        {
            return Err(PrepError::Invalid);
        }
        Ok(Terms {
            token: context.token_id,
            amount,
            balance,
            blinding,
            sequence,
            previous_memo,
            deployment,
            nonce,
            valid_after,
            expires_at_slot,
            expires_at,
            destination,
        })
    }

    fn authorized_terms(&self, now: u64) -> Result<Terms> {
        let terms = self.terms(now)?;
        crypto::authenticated_message(
            &self.sender_route.owner_pubkey_hash,
            &self.approval.owner_public_key,
            &self.approval.signature,
            self.context.message(&terms).as_bytes(),
        )?;
        Ok(terms)
    }
}

impl ApprovalContext {
    fn message(&self, terms: &Terms) -> String {
        let opening = [
            "TSN_TIN_EXIT_OPENING_V1",
            &self.route_key_commitment,
            &self.token_id.to_string(),
            &self.owner_sequence,
            &self.previous_memo_commitment,
            &self.balance,
            &self.blinding,
            &self.nonce,
        ]
        .join("\n");
        let opening_digest = hex::encode(crypto::sha(&[opening.as_bytes()]));
        let nonce_commitment = hex::encode(crypto::sha(&[
            b"TSN_TIN_EXIT_NONCE_V1\n",
            self.nonce.as_bytes(),
        ]));
        let precision = usize::from(self.token_decimals);
        let scale = 10u64.pow(u32::from(self.token_decimals));
        let fraction = format!("{:0>precision$}", terms.amount % scale);
        let fraction = fraction.trim_end_matches('0');
        let mut display_amount = (terms.amount / scale).to_string();
        if !fraction.is_empty() {
            display_amount.push('.');
            display_amount.push_str(fraction);
        }
        format!(
            "TSN TIN Public Wallet Payout Approval\n---\nAction: TIN Exit\n\
             Purpose: Pay the public wallet and share this sender balance opening with TSN Node\n\
             Sender TIN: {}\nAsset ID: {}\nToken Mint: {}\nToken Program: {}\nToken Decimals: {}\n\
             Amount: {display_amount}\nAmount Base Units: {}\nDestination Wallet: {}\nDestination Token Account: {}\n\
             Sender Head Sequence: {}\nPredecessor Memo Commitment: {}\n\
             Opening Digest: {opening_digest}\nDeployment Commitment: {}\nNonce Commitment: {nonce_commitment}\n\
             Valid After Slot: {}\nExpires At Slot: {}\nExpires: {}\nDomain: {}",
            self.sender_tin,
            self.token_id,
            self.token_mint_address,
            self.token_program,
            self.token_decimals,
            self.amount_base_units,
            self.destination_owner,
            self.destination_token_account,
            self.owner_sequence,
            self.previous_memo_commitment,
            self.deployment_commitment,
            terms.valid_after,
            terms.expires_at_slot,
            utc_expiry(terms.expires_at),
            domain_display(),
        )
    }
}

fn associated_token_address(
    owner: &[u8; 32],
    program: &[u8; 32],
    mint: &[u8; 32],
) -> Result<[u8; 32]> {
    let associated = crypto::pubkey(ASSOCIATED_TOKEN_PROGRAM)?;
    (0..=u8::MAX)
        .rev()
        .map(|bump| {
            crypto::sha(&[
                owner,
                program,
                mint,
                &[bump],
                &associated,
                b"ProgramDerivedAddress",
            ])
        })
        .find(|candidate| CompressedEdwardsY(*candidate).decompress().is_none())
        .ok_or(PrepError::Invalid)
}

fn utc_expiry(seconds: u64) -> String {
    let mut days = seconds / 86_400;
    let mut year = 1970;
    let leap = |year| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    while days >= 365 + u64::from(leap(year)) {
        days -= 365 + u64::from(leap(year));
        year += 1;
    }
    let mut month = 1;
    for length in [
        31,
        28 + u64::from(leap(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ] {
        if days < length {
            break;
        }
        days -= length;
        month += 1;
    }
    let day = days + 1;
    let hour = (seconds / 3600) % 24;
    let minute = (seconds / 60) % 60;
    let second = seconds % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.000Z")
}

const PUBLIC_FIELDS: [&str; 21] = [
    "oldGlobalRoot",
    "newGlobalRoot",
    "tipRouteRoot",
    "rootSequence",
    "deploymentCommitment",
    "assetId",
    "validAfterSlot",
    "expiresAtSlot",
    "publicAmount",
    "destinationCommitment",
    "amountCommitment",
    "authorizationCommitment",
    "actionCommitment",
    "nullifier",
    "memoCommitment",
    "successorPortfolioRoot",
    "successorBalanceX",
    "successorBalanceY",
    "encryptedBlindingDelta",
    "deltaEphemeralPublicX",
    "deltaEphemeralPublicY",
];

pub(super) fn prepare(
    input: Inputs,
    snapshots: &Snapshots,
    rng: &mut impl RngCore,
) -> Result<Prepared> {
    prepare_at(input, snapshots, rng, crate::authorization::unix_seconds())
}

fn prepare_at(
    input: Inputs,
    snapshots: &Snapshots,
    rng: &mut impl RngCore,
    now: u64,
) -> Result<Prepared> {
    let terms = input.authorized_terms(now)?;
    let old_root = crypto::hex_field(&input.old_root)?;
    let tip_root = crypto::hex_field(&input.tip_root)?;
    let next_root_sequence = input
        .root_sequence
        .checked_add(1)
        .ok_or(PrepError::Invalid)?;
    let next_sequence = terms.sequence.checked_add(1).ok_or(PrepError::Invalid)?;
    let route = input.sender_route.fields()?;
    if [old_root, tip_root, route.key].iter().any(Zero::is_zero) {
        return Err(PrepError::Invalid);
    }

    let mut hashes = Hashes::new()?;
    let (tip, leaves) = snapshots.tip(&input.tip_root, &mut hashes)?;
    let route_index = route_index(&route, &leaves, &mut hashes)?;
    let mut state = snapshots.state(&input.old_root)?;
    let (mut heads, mut spends) = state.trees(old_root, &mut hashes)?;
    let head = state
        .heads
        .get_mut(&scalar_hex(route.key))
        .ok_or(PrepError::Invalid)?;
    let prior = head.point(terms.token)?.ok_or(PrepError::Invalid)?;
    if head.sequence != input.context.owner_sequence
        || head.memo_commitment != input.context.previous_memo_commitment
        || prior != balance_point(terms.balance, terms.blinding)?
    {
        return Err(PrepError::Invalid);
    }
    let prior_action = crypto::hex_field(&head.action_commitment)?;
    let mut portfolio = head.portfolio_tree(&mut hashes)?;
    let prior_portfolio = portfolio.root;

    let asset = Scalar::from(terms.token);
    let payout = Scalar::from(terms.amount);
    let nullifier = hashes.hash(&[
        crypto::reduce(b"TSN_GPRU_TIN_EXIT_NULLIFIER_V1"),
        route.key,
        terms.nonce,
    ])?;
    let spend_key = hashes.hash(&[nullifier])?;
    let spend_index = crypto::index(spend_key);
    if nullifier.is_zero() || spend_key.is_zero() || spends.get(spend_index).is_some() {
        return Err(PrepError::Invalid);
    }
    let amount_blinding = crypto::random_field(rng)?;
    let amount_commitment = hashes.hash(&[
        crypto::reduce(b"TSN_TIN_EXIT_AMOUNT_V1"),
        asset,
        payout,
        amount_blinding,
        nullifier,
    ])?;
    let context = hashes.hash(&[
        crypto::reduce(b"TSN_TIN_EXIT_CONTEXT_V1"),
        terms.deployment,
        asset,
        terms.valid_after.into(),
        terms.expires_at_slot.into(),
    ])?;
    let nonce_context = hashes.hash(&[context, terms.nonce])?;
    let authorization = hashes.hash(&[
        crypto::reduce(b"TSN_TIN_EXIT_APPROVAL_V1"),
        route.key,
        terms.destination,
        amount_commitment,
        nonce_context,
    ])?;
    let action = hashes.hash(&[
        3u64.into(),
        asset,
        amount_commitment,
        authorization,
        nullifier,
    ])?;
    if [amount_commitment, authorization, action]
        .iter()
        .any(Zero::is_zero)
    {
        return Err(PrepError::Invalid);
    }

    let new_balance = terms.balance - u128::from(terms.amount);
    let delta = crypto::sample(rng, &SUBORDER)?;
    let sum = crypto::bigint(terms.blinding) + crypto::bigint(delta);
    let new_blinding = crypto::reduce(&(&sum % &*SUBORDER).to_bytes_be());
    let carry = u64::from(sum >= *SUBORDER);
    let successor = balance_point(new_balance, new_blinding)?;
    let portfolio_path = portfolio.siblings(terms.token.into());
    let portfolio_leaf = hashes.hash(&[asset, successor.x, successor.y])?;
    portfolio.insert(terms.token.into(), portfolio_leaf, &mut hashes)?;
    let cipher = crypto::encrypt_delta(route.scan, delta, rng)?;
    let header = [
        portfolio.root,
        successor.x,
        successor.y,
        action,
        cipher.encrypted,
        cipher.public.x,
        cipher.public.y,
    ];
    // Exit uses the outbound owner recovery fields and binary envelope with its own TCAP Memo tag.
    let memo = memo::balance_action(
        route.record_key,
        memo::BalanceAction::Exit,
        next_sequence,
        terms.previous_memo,
        terms.token,
        terms.amount,
        amount_blinding,
        header,
        rng,
    )?;
    if memo.commitment.is_zero() {
        return Err(PrepError::Invalid);
    }

    let head_index = crypto::index(route.key);
    let account_path = heads.siblings(head_index);
    let nullifier_path = spends.siblings(spend_index);
    let head_leaf = hashes.hash(&[
        route.key,
        next_sequence.into(),
        memo.commitment,
        action,
        portfolio.root,
    ])?;
    heads.insert(head_index, head_leaf, &mut hashes)?;
    spends.insert(spend_index, spend_key, &mut hashes)?;
    let new_root = hashes.hash(&[heads.root, spends.root])?;
    if new_root == old_root || new_root.is_zero() {
        return Err(PrepError::Invalid);
    }
    head.sequence = next_sequence.to_string();
    head.memo_commitment = scalar_hex(memo.commitment);
    head.action_commitment = scalar_hex(action);
    head.portfolio
        .insert(terms.token.to_string(), successor.into());
    state.nullifiers.push(scalar_hex(nullifier));

    let public = [
        old_root,
        new_root,
        tip_root,
        input.root_sequence.into(),
        terms.deployment,
        asset,
        terms.valid_after.into(),
        terms.expires_at_slot.into(),
        payout,
        terms.destination,
        amount_commitment,
        authorization,
        action,
        nullifier,
        memo.commitment,
        portfolio.root,
        successor.x,
        successor.y,
        cipher.encrypted,
        cipher.public.x,
        cipher.public.y,
    ];
    let path = |values: Vec<Scalar>| {
        values
            .into_iter()
            .map(crypto::scalar_text)
            .collect::<Vec<_>>()
    };
    let text = crypto::scalar_text;
    let mut witness = json!({
        "amountBlinding": text(amount_blinding), "nonce": text(terms.nonce), "lookup": text(route.lookup),
        "routeKey": text(route.key), "policy": text(route.policy), "scanX": text(route.scan.x), "scanY": text(route.scan.y),
        "routeIndex": route_index.to_string(), "routeSiblings": path(tip.siblings(route_index)),
        "sequence": terms.sequence.to_string(), "priorMemo": text(terms.previous_memo), "priorAction": text(prior_action),
        "priorPortfolio": text(prior_portfolio), "firstToken": "0", "portfolioSiblings": path(portfolio_path),
        "priorBalanceX": text(prior.x), "priorBalanceY": text(prior.y), "oldBalance": terms.balance.to_string(),
        "oldBlinding": text(terms.blinding), "newBalance": new_balance.to_string(), "newBlinding": text(new_blinding),
        "blindingDelta": text(delta), "blindingCarry": carry.to_string(), "deltaEphemeralScalar": text(cipher.scalar),
        "sharedXReduction": text(cipher.reduction), "sharedXCarry": text(cipher.shared_carry),
        "encryptedDeltaCarry": text(cipher.encrypted_carry), "accountSiblings": path(account_path),
        "nullifierSiblings": path(nullifier_path),
    });
    witness.as_object_mut().ok_or(PrepError::Invalid)?.extend(
        PUBLIC_FIELDS
            .into_iter()
            .zip(public)
            .map(|(name, value)| (name.into(), Value::String(text(value)))),
    );
    let transition = json!({
        "previousTcapRoot": input.old_root, "newTcapRoot": scalar_hex(new_root), "tcapRootSequence": next_root_sequence.to_string(),
        "tokenId": terms.token, "tokenMintAddress": input.context.token_mint_address, "tokenProgram": input.context.token_program,
        "amountBaseUnits": input.context.amount_base_units, "destinationOwner": input.context.destination_owner,
        "destinationTokenAccount": input.context.destination_token_account, "destinationCommitment": scalar_hex(terms.destination),
        "amountCommitment": scalar_hex(amount_commitment), "authorizationCommitment": scalar_hex(authorization),
        "actionCommitment": scalar_hex(action), "nullifier": scalar_hex(nullifier), "memoPayload": memo.payload,
        "deploymentCommitment": input.context.deployment_commitment, "validAfterSlot": input.context.valid_after_slot,
        "expiresAtSlot": input.context.expires_at_slot,
    });
    Ok(Prepared {
        public_inputs: public.map(scalar_hex).into(),
        memo_commitments: vec![scalar_hex(memo.commitment)],
        transition,
        witness,
        candidate: Some(Candidate {
            root: scalar_hex(new_root),
            state,
        }),
        opening: None,
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::engine::validate_public_inputs;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use curve25519_dalek::{
        constants::RISTRETTO_BASEPOINT_COMPRESSED, ristretto::RistrettoPoint,
        scalar::Scalar as CurveScalar,
    };
    use ed25519_dalek::{Signer, SigningKey};
    use rand::{SeedableRng, rngs::StdRng};
    use sha3::Sha3_512;
    use std::{collections::HashMap, fs};
    use tempfile::TempDir;

    use super::super::state::{Sparse, State};

    const NOW: u64 = 1_795_871_760;
    const VECTOR: &str =
        include_str!("../../../../../contracts/fixtures/tin-exit-approval-v1.json");

    fn fixture() -> Value {
        let vector: Value = serde_json::from_str(VECTOR).unwrap();
        let context = &vector["approval"];
        json!({
            "context": context,
            "approval": {"ownerPublicKey": vector["ownerPublicKey"], "signature": vector["signature"]},
            "senderTin": context["senderTin"],
            "senderRoute": {
                "lookupCommitment": "09".repeat(32), "gpruElgamalKeyCommitment": context["routeKeyCommitment"],
                "gpruBalanceScanPublicKeyX": scalar_hex(crypto::BASE.x), "gpruBalanceScanPublicKeyY": scalar_hex(crypto::BASE.y),
                "policyCommitment": "0a".repeat(32), "gpruElgamalPublicKey": "0b".repeat(32),
                "ownerPubkeyHash": vector["ownerCommitment"],
            },
            "oldRoot": "09".repeat(32), "tipRoot": "09".repeat(32), "rootSequence": 12, "currentSlot": vector["currentSlot"],
            "asset": {
                "tokenId": context["tokenId"], "tokenMintAddress": context["tokenMintAddress"],
                "tokenProgram": context["tokenProgram"], "tokenDecimals": context["tokenDecimals"],
            },
            "expectedDeploymentCommitment": context["deploymentCommitment"],
        })
    }

    #[test]
    fn preserves_the_sdk_and_node_approval_vector() {
        let vector: Value = serde_json::from_str(VECTOR).unwrap();
        let expected = vector["message"]
            .as_array()
            .unwrap()
            .iter()
            .map(|line| line.as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        let input: Inputs = serde_json::from_value(fixture()).unwrap();
        let terms = input.authorized_terms(NOW).unwrap();
        assert_eq!(input.context.message(&terms), expected);
        assert_eq!(terms.amount, u64::MAX);
        assert!(input.authorized_terms(NOW - 1).is_err());
        assert!(input.authorized_terms(terms.expires_at).is_err());
        assert_eq!(utc_expiry(951_782_400), "2000-02-29T00:00:00.000Z");
        assert_eq!(utc_expiry(MAX_TIMESTAMP), "9999-12-31T23:59:59.000Z");
        for (field, value) in [
            ("destinationOwner", json!(input.context.token_mint_address)),
            ("amountBaseUnits", json!("1")),
            ("previousMemoCommitment", json!("0a".repeat(32))),
            ("balance", json!("18446744073709551615000001")),
        ] {
            let mut altered = fixture();
            altered["context"][field] = value;
            let input: Inputs = serde_json::from_value(altered).unwrap();
            assert!(input.authorized_terms(NOW).is_err());
        }
    }

    fn sign(mut input: Value, key: &SigningKey) -> Inputs {
        input["approval"]["ownerPublicKey"] = json!(hex::encode(key.verifying_key().to_bytes()));
        let mut values: Inputs = serde_json::from_value(input).unwrap();
        let terms = values.terms(NOW).unwrap();
        values.approval.signature = hex::encode(
            key.sign(values.context.message(&terms).as_bytes())
                .to_bytes(),
        );
        values
    }

    struct SnapshotFixture {
        _directory: TempDir,
        snapshots: Snapshots,
        input: Value,
        key: SigningKey,
        route_key: Scalar,
    }

    fn snapshot_fixture(amount: u64, spent: bool) -> SnapshotFixture {
        let directory = tempfile::tempdir().unwrap();
        let snapshots = Snapshots::open(directory.path().to_owned()).unwrap();
        let key = SigningKey::from_bytes(&[73; 32]);
        let generator =
            RistrettoPoint::hash_from_bytes::<Sha3_512>(RISTRETTO_BASEPOINT_COMPRESSED.as_bytes());
        let owner_key = (CurveScalar::from(5u64) * generator).compress().to_bytes();
        let route_commitment =
            crypto::sha(&[b"TSN_GPRU_ELGAMAL_KEY_COMMITMENT_V1\0", &[1], &owner_key]);
        let route_key = crypto::reduce(&route_commitment);
        let mut input = fixture();
        input["context"]["routeKeyCommitment"] = json!(hex::encode(route_commitment));
        input["context"]["amountBaseUnits"] = json!(amount.to_string());
        input["context"]["balance"] = json!("100");
        input["context"]["blinding"] = json!("17");
        input["context"]["ownerSequence"] = json!("2");
        input["senderRoute"]["gpruElgamalKeyCommitment"] = json!(hex::encode(route_commitment));
        input["senderRoute"]["gpruElgamalPublicKey"] = json!(hex::encode(owner_key));
        input["senderRoute"]["ownerPubkeyHash"] =
            json!(hex::encode(crypto::sha(&[&key.verifying_key().to_bytes()])));
        let route: Route = serde_json::from_value(input["senderRoute"].clone()).unwrap();
        let mut hashes = Hashes::new().unwrap();
        let tip_leaf = route.fields().unwrap().leaf(&mut hashes).unwrap();
        let tip = Sparse::new(32, HashMap::from([(0, tip_leaf)]), &mut hashes).unwrap();
        let tip_root = scalar_hex(tip.root);
        let tip_data = json!({"version": 1, "leaves": [crypto::scalar_text(tip_leaf)]});
        fs::write(
            directory.path().join(format!("tip-{tip_root}.json")),
            serde_json::to_vec(&tip_data).unwrap(),
        )
        .unwrap();
        input["tipRoot"] = json!(tip_root);

        let memo = crypto::hex_field(input["context"]["previousMemoCommitment"].as_str().unwrap())
            .unwrap();
        let balance = balance_point(100, 17u64.into()).unwrap();
        let token = u32::MAX;
        let asset = Scalar::from(token);
        let leaf = hashes.hash(&[asset, balance.x, balance.y]).unwrap();
        let portfolio =
            Sparse::new(32, HashMap::from([(u128::from(token), leaf)]), &mut hashes).unwrap();
        let head = hashes
            .hash(&[route_key, 2u64.into(), memo, 201u64.into(), portfolio.root])
            .unwrap();
        let heads = Sparse::new(
            128,
            HashMap::from([(crypto::index(route_key), head)]),
            &mut hashes,
        )
        .unwrap();
        let nonce = crypto::hex_field(input["context"]["nonce"].as_str().unwrap()).unwrap();
        let nullifier = hashes
            .hash(&[
                crypto::reduce(b"TSN_GPRU_TIN_EXIT_NULLIFIER_V1"),
                route_key,
                nonce,
            ])
            .unwrap();
        let spent_key = hashes.hash(&[nullifier]).unwrap();
        let (spent_leaves, nullifiers) = if spent {
            (
                HashMap::from([(crypto::index(spent_key), spent_key)]),
                vec![scalar_hex(nullifier)],
            )
        } else {
            (HashMap::new(), Vec::new())
        };
        let spends = Sparse::new(128, spent_leaves, &mut hashes).unwrap();
        let old_root = scalar_hex(hashes.hash(&[heads.root, spends.root]).unwrap());
        let state = json!({"version": 1, "heads": {(scalar_hex(route_key)): {
            "sequence": "2", "memoCommitment": scalar_hex(memo), "actionCommitment": scalar_hex(201u64.into()),
            "portfolio": {(token.to_string()): {"x": crypto::scalar_text(balance.x), "y": crypto::scalar_text(balance.y)}},
        }}, "nullifiers": nullifiers});
        let _: State = serde_json::from_value(state.clone()).unwrap();
        fs::write(
            directory.path().join(format!("tcap-{old_root}.json")),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        input["oldRoot"] = json!(old_root);
        SnapshotFixture {
            _directory: directory,
            snapshots,
            input,
            key,
            route_key,
        }
    }

    pub(in crate::preparation::application) fn prepared_fixture(amount: u64) -> Prepared {
        let fixture = snapshot_fixture(amount, false);
        prepare_at(
            sign(fixture.input, &fixture.key),
            &fixture.snapshots,
            &mut StdRng::seed_from_u64(125),
            NOW,
        )
        .unwrap()
    }

    #[test]
    fn stages_partial_and_full_exits_with_canonical_public_inputs_and_memo() {
        for (amount, remaining) in [(30, "70"), (100, "0")] {
            let prepared = prepared_fixture(amount);
            assert_eq!(prepared.witness["newBalance"], remaining);
            assert_eq!(prepared.public_inputs.len(), PUBLIC_FIELDS.len());
            validate_public_inputs(&prepared.public_inputs).unwrap();
            let opened: Vec<_> = PUBLIC_FIELDS
                .iter()
                .map(|name| {
                    scalar_hex(crypto::decimal(prepared.witness[*name].as_str().unwrap()).unwrap())
                })
                .collect();
            assert_eq!(prepared.public_inputs, opened);
            let memo = prepared.transition["memoPayload"].as_str().unwrap();
            let encoded = memo.strip_prefix("TSN_GPRU_TIN_EXIT_MEMO_V1:").unwrap();
            let raw = URL_SAFE_NO_PAD.decode(encoded).unwrap();
            assert_eq!(encoded.len(), 555);
            assert_eq!(raw.len(), 416);
            assert_eq!(&raw[..2], &[1, 0]);
            for (index, input) in [15, 16, 17, 12, 18, 19, 20].into_iter().enumerate() {
                assert_eq!(
                    hex::encode(&raw[2 + 32 * index..34 + 32 * index]),
                    prepared.public_inputs[input]
                );
            }
            assert_eq!(
                scalar_hex(crypto::reduce(&crypto::sha(&[memo.as_bytes()]))),
                prepared.public_inputs[14]
            );
            assert_eq!(
                prepared.memo_commitments,
                [prepared.public_inputs[14].clone()]
            );
            let candidate = prepared.candidate.unwrap();
            let mut hashes = Hashes::new().unwrap();
            candidate
                .state
                .trees(crypto::hex_field(&candidate.root).unwrap(), &mut hashes)
                .unwrap();
            assert_eq!(
                candidate.state.nullifiers,
                [prepared.public_inputs[13].clone()]
            );
            assert_eq!(prepared.transition["amountBaseUnits"], amount.to_string());
            for private in ["oldBalance", "blindingDelta", "nonce", "amountBlinding"] {
                assert!(prepared.transition.get(private).is_none());
            }
        }
    }

    #[test]
    fn rejects_overspend_wrong_opening_and_reused_nullifier() {
        let clean = snapshot_fixture(30, false);
        let mut rng = StdRng::seed_from_u64(125);
        let mut overspend = clean.input.clone();
        overspend["context"]["amountBaseUnits"] = json!("101");
        let overspend: Inputs = serde_json::from_value(overspend).unwrap();
        assert!(prepare_at(overspend, &clean.snapshots, &mut rng, NOW).is_err());
        let mut substituted = clean.input;
        substituted["context"]["balance"] = json!("101");
        let opening = sign(substituted, &clean.key);
        assert!(opening.authorized_terms(NOW).is_ok());
        assert!(prepare_at(opening, &clean.snapshots, &mut rng, NOW).is_err());
        let replay = snapshot_fixture(30, true);
        assert_eq!(clean.route_key, replay.route_key);
        assert!(
            prepare_at(
                sign(replay.input, &replay.key),
                &replay.snapshots,
                &mut rng,
                NOW
            )
            .is_err()
        );
    }
}
