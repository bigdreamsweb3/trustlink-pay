use super::crypto::{self, BASE, BLINDING_BASE, DeltaCipher, Hashes, Point, SUBORDER, Scalar};
use super::state::{Candidate, Head, Route, RouteFields, Snapshots, Sparse};
use super::{PrepError, Prepared, Result, memo};
use ark_ff::Zero;
use rand::RngCore;
use serde::Deserialize;
use serde_json::json;

const ACTION_KIND: u64 = 4;
const OPENING_TAG: &str = "tsn-gpru-tin-debit-opening-v1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Inputs {
    old_root: String,
    tip_root: String,
    root_sequence: u64,
    current_slot: u64,
    token_id: u32,
    sender_route: Route,
    recipient_route: Route,
    amount_base_units: String,
    nonce: String,
    amount_blinding: String,
    deployment_commitment: String,
    expected_deployment_commitment: String,
    valid_after_slot: String,
    expires_at_slot: String,
    approval: Approval,
    sender_opening: Opening,
    reserve: Reserve,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Approval {
    owner_public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Opening {
    version: u8,
    record_type: String,
    leg: u8,
    authorization_commitment: String,
    route_key_commitment: String,
    token_id: u32,
    sequence: String,
    previous_memo_commitment: String,
    balance: String,
    blinding: String,
    owner_public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reserve {
    asset_id: u32,
    actual_assets: u64,
    pending_liabilities: u64,
    settled_confidential_liabilities: u64,
    authorized_withdrawal_liabilities: u64,
    reserved_refund_liabilities: u64,
    transfer_pending: u64,
}

impl Reserve {
    fn validate(&self, token_id: u32) -> Result<()> {
        let liabilities = [
            self.pending_liabilities,
            self.settled_confidential_liabilities,
            self.authorized_withdrawal_liabilities,
            self.reserved_refund_liabilities,
            self.transfer_pending,
        ];
        let total = liabilities.into_iter().map(u128::from).sum::<u128>();
        if self.asset_id != token_id || total > u128::from(self.actual_assets) {
            return Err(PrepError::Invalid);
        }
        Ok(())
    }
}

struct Statement {
    token_id: u32,
    amount: u64,
    nonce: Scalar,
    amount_blinding: Scalar,
    deployment: Scalar,
    valid_after: u64,
    expires_at: u64,
}

impl Statement {
    fn parse(input: &Inputs) -> Result<Self> {
        let amount = crypto::exact_u64(&input.amount_base_units)?;
        let nonce = crypto::decimal(&input.nonce)?;
        let amount_blinding = crypto::decimal(&input.amount_blinding)?;
        let deployment = crypto::hex_field(&input.deployment_commitment)?;
        let valid_after = crypto::exact_u64(&input.valid_after_slot)?;
        let expires_at = crypto::exact_u64(&input.expires_at_slot)?;
        if input.token_id == 0
            || amount == 0
            || [nonce, amount_blinding, deployment]
                .iter()
                .any(Zero::is_zero)
            || input.deployment_commitment != input.expected_deployment_commitment
            || expires_at == 0
            || !(valid_after..=expires_at).contains(&input.current_slot)
        {
            return Err(PrepError::Invalid);
        }
        Ok(Self {
            token_id: input.token_id,
            amount,
            nonce,
            amount_blinding,
            deployment,
            valid_after,
            expires_at,
        })
    }

    fn commitments(
        &self,
        sender: Scalar,
        recipient: Scalar,
        hashes: &mut Hashes,
    ) -> Result<Commitments> {
        let token = Scalar::from(self.token_id);
        let nullifier = hashes.hash(&[
            crypto::reduce(b"TSN_TIN_DEBIT_NULLIFIER_V1"),
            sender,
            self.nonce,
        ])?;
        let amount = hashes.hash(&[
            crypto::reduce(b"TSN_TIN_DEBIT_VALUE_V1"),
            token,
            self.amount.into(),
            self.amount_blinding,
            nullifier,
        ])?;
        let context = hashes.hash(&[
            crypto::reduce(b"TSN_TIN_DEBIT_CONTEXT_V1"),
            self.deployment,
            token,
            self.valid_after.into(),
            self.expires_at.into(),
        ])?;
        let context_nonce = hashes.hash(&[context, self.nonce])?;
        let authorization = hashes.hash(&[
            crypto::reduce(b"TSN_TIN_DEBIT_AUTH_V1"),
            sender,
            recipient,
            amount,
            context_nonce,
        ])?;
        let action = hashes.hash(&[ACTION_KIND.into(), token, amount, authorization, nullifier])?;
        if [nullifier, amount, authorization, action]
            .iter()
            .any(Zero::is_zero)
        {
            return Err(PrepError::Invalid);
        }
        Ok(Commitments {
            nullifier,
            amount,
            authorization,
            action,
        })
    }
}

struct Commitments {
    nullifier: Scalar,
    amount: Scalar,
    authorization: Scalar,
    action: Scalar,
}

pub(super) fn domain_display() -> String {
    let digest = crypto::sha(&[b"trustlink-pay:tsn:canonical-signing:v1"]);
    format!("...{}", hex::encode(&digest[28..]))
}

fn approval_message(authorization: &str) -> String {
    format!(
        "TSN TIN Balance Payment Approval\n---\n\
         Purpose: Approve the amount and recipient bound to this payment commitment\n\
         Payment Commitment: {authorization}\nDomain: {}",
        domain_display()
    )
}

impl Opening {
    fn message(&self) -> String {
        let digest_input = [
            self.leg.to_string(),
            self.authorization_commitment.clone(),
            self.route_key_commitment.clone(),
            self.token_id.to_string(),
            self.sequence.clone(),
            self.previous_memo_commitment.clone(),
            self.balance.clone(),
            self.blinding.clone(),
        ]
        .join("\n");
        let digest = hex::encode(crypto::sha(&[digest_input.as_bytes()]));
        format!(
            "TSN Sender Balance Verification\n---\n\
             Purpose: Share my sender balance opening with TSN Node to verify this payment\n\
             Payment Commitment: {}\nAsset ID: {}\nSender Head Sequence: {}\n\
             Opening Digest: {digest}\nDomain: {}",
            self.authorization_commitment,
            self.token_id,
            self.sequence,
            domain_display()
        )
    }

    fn verify(
        &self,
        route: &Route,
        token_id: u32,
        authorization: &str,
        head: &Head,
    ) -> Result<(u128, Scalar)> {
        if self.version != 1
            || self.record_type != OPENING_TAG
            || self.leg != 0
            || self.authorization_commitment != authorization
            || self.route_key_commitment != route.key_commitment()
            || self.token_id != token_id
            || self.sequence != head.sequence
            || self.previous_memo_commitment != head.memo_commitment
        {
            return Err(PrepError::Invalid);
        }
        let balance = self
            .balance
            .parse::<u128>()
            .map_err(|_| PrepError::Invalid)?;
        let blinding = crypto::decimal(&self.blinding)?;
        if balance.to_string() != self.balance || crypto::bigint(blinding) >= *SUBORDER {
            return Err(PrepError::Invalid);
        }
        crypto::authenticated_message(
            &route.owner_pubkey_hash,
            &self.owner_public_key,
            &self.signature,
            self.message().as_bytes(),
        )?;
        Ok((balance, blinding))
    }
}

pub(super) fn balance_point(balance: u128, blinding: Scalar) -> Result<Point> {
    BASE.mul(&balance.into())?
        .add(BLINDING_BASE.mul(&crypto::bigint(blinding))?)
}

struct Leg {
    route_index: u128,
    route_path: Vec<Scalar>,
    sequence: u64,
    previous_memo: Scalar,
    previous_action: Scalar,
    previous_portfolio: Scalar,
    first_token: bool,
    portfolio_path: Vec<Scalar>,
    prior: Point,
    old_balance: u128,
    old_blinding: Scalar,
    new_balance: u128,
    new_blinding: Scalar,
    delta: Scalar,
    carry: Scalar,
    account_path: Vec<Scalar>,
    next_portfolio: Scalar,
    successor: Point,
    cipher: DeltaCipher,
    memo: memo::Memo,
}

pub(super) fn route_index(
    route: &RouteFields,
    leaves: &[Scalar],
    hashes: &mut Hashes,
) -> Result<u128> {
    let expected = route.leaf(hashes)?;
    let mut matches = leaves
        .iter()
        .enumerate()
        .filter(|(_, leaf)| **leaf == expected);
    let (index, _) = matches.next().ok_or(PrepError::Invalid)?;
    if matches.next().is_some() {
        return Err(PrepError::Invalid);
    }
    Ok(index as u128)
}

#[allow(clippy::too_many_arguments)]
fn update_head(
    side: u8,
    route: &RouteFields,
    route_index: u128,
    tip_tree: &Sparse,
    head: &mut Head,
    heads: &mut Sparse,
    statement: &Statement,
    commitments: &Commitments,
    opening: Option<(u128, Scalar)>,
    hashes: &mut Hashes,
    rng: &mut impl RngCore,
) -> Result<Leg> {
    let sequence = crypto::exact_u64(&head.sequence)?;
    let next_sequence = sequence.checked_add(1).ok_or(PrepError::Invalid)?;
    let previous_memo = crypto::hex_field(&head.memo_commitment)?;
    let previous_action = crypto::hex_field(&head.action_commitment)?;
    let mut portfolio = head.portfolio_tree(hashes)?;
    let previous_portfolio = portfolio.root;
    let token = statement.token_id;
    let portfolio_path = portfolio.siblings(token.into());
    let prior = head.point(token)?;
    let first_token = prior.is_none();
    let prior = prior.unwrap_or_else(Point::identity);
    let delta = crypto::sample(rng, &SUBORDER)?;
    let (old_balance, old_blinding, new_balance, new_blinding, carry, successor) =
        if let Some((old_balance, old_blinding)) = opening {
            if first_token || balance_point(old_balance, old_blinding)? != prior {
                return Err(PrepError::Invalid);
            }
            let new_balance = old_balance
                .checked_sub(statement.amount.into())
                .ok_or(PrepError::Invalid)?;
            let sum = crypto::bigint(old_blinding) + crypto::bigint(delta);
            let new_blinding = crypto::reduce(&(&sum % &*SUBORDER).to_bytes_be());
            let carry = Scalar::from(u64::from(sum >= *SUBORDER));
            let successor = balance_point(new_balance, new_blinding)?;
            (
                old_balance,
                old_blinding,
                new_balance,
                new_blinding,
                carry,
                successor,
            )
        } else {
            let zero = Scalar::zero();
            (
                0,
                zero,
                0,
                zero,
                zero,
                prior.increment(statement.amount, delta)?,
            )
        };
    let portfolio_leaf = hashes.hash(&[token.into(), successor.x, successor.y])?;
    portfolio.insert(token.into(), portfolio_leaf, hashes)?;
    let next_portfolio = portfolio.root;
    let cipher = crypto::encrypt_delta(route.scan, delta, rng)?;
    let header = [
        next_portfolio,
        successor.x,
        successor.y,
        commitments.action,
        cipher.encrypted,
        cipher.public.x,
        cipher.public.y,
    ];
    let memo = memo::balance_action(
        route.record_key,
        memo::BalanceAction::Debit(side),
        next_sequence,
        previous_memo,
        token,
        statement.amount,
        statement.amount_blinding,
        header,
        rng,
    )?;
    if memo.commitment.is_zero() {
        return Err(PrepError::Invalid);
    }
    let index = crypto::index(route.key);
    let account_path = heads.siblings(index);
    let head_leaf = hashes.hash(&[
        route.key,
        next_sequence.into(),
        memo.commitment,
        commitments.action,
        next_portfolio,
    ])?;
    heads.insert(index, head_leaf, hashes)?;
    head.sequence = next_sequence.to_string();
    head.memo_commitment = crypto::scalar_hex(memo.commitment);
    head.action_commitment = crypto::scalar_hex(commitments.action);
    head.portfolio.insert(token.to_string(), successor.into());
    Ok(Leg {
        route_index,
        route_path: tip_tree.siblings(route_index),
        sequence,
        previous_memo,
        previous_action,
        previous_portfolio,
        first_token,
        portfolio_path,
        prior,
        old_balance,
        old_blinding,
        new_balance,
        new_blinding,
        delta,
        carry,
        account_path,
        next_portfolio,
        successor,
        cipher,
        memo,
    })
}

pub(super) fn prepare(
    input: Inputs,
    snapshots: &Snapshots,
    rng: &mut impl RngCore,
) -> Result<Prepared> {
    let statement = Statement::parse(&input)?;
    input.reserve.validate(statement.token_id)?;
    let next_root_sequence = input
        .root_sequence
        .checked_add(1)
        .ok_or(PrepError::Invalid)?;
    let old_root = crypto::hex_field(&input.old_root)?;
    let tip_root = crypto::hex_field(&input.tip_root)?;
    if old_root.is_zero() || tip_root.is_zero() {
        return Err(PrepError::Invalid);
    }
    let routes = [
        input.sender_route.fields()?,
        input.recipient_route.fields()?,
    ];
    if routes
        .iter()
        .any(|route| route.key.is_zero() || route.scan.x.is_zero())
        || crypto::index(routes[0].key) == crypto::index(routes[1].key)
    {
        return Err(PrepError::Invalid);
    }
    let mut hashes = Hashes::new()?;
    let commitments = statement.commitments(routes[0].key, routes[1].key, &mut hashes)?;
    let authorization = crypto::scalar_hex(commitments.authorization);
    crypto::authenticated_message(
        &input.sender_route.owner_pubkey_hash,
        &input.approval.owner_public_key,
        &input.approval.signature,
        approval_message(&authorization).as_bytes(),
    )?;

    let mut state = snapshots.state(&input.old_root)?;
    let sender_key = crypto::scalar_hex(routes[0].key);
    let sender = state.heads.get(&sender_key).ok_or(PrepError::Invalid)?;
    let opening = input.sender_opening.verify(
        &input.sender_route,
        statement.token_id,
        &authorization,
        sender,
    )?;
    let (mut heads, mut spends) = state.trees(old_root, &mut hashes)?;
    let spend_key = hashes.hash(&[commitments.nullifier])?;
    let spend_index = crypto::index(spend_key);
    if spends.get(spend_index).is_some() {
        return Err(PrepError::Invalid);
    }
    let nullifier_path = spends.siblings(spend_index);

    let (tip_tree, leaves) = snapshots.tip(&input.tip_root, &mut hashes)?;
    let mut legs = Vec::with_capacity(2);
    for (side, route) in routes.iter().enumerate() {
        let key = crypto::scalar_hex(route.key);
        let index = crypto::index(route.key);
        if !state.heads.contains_key(&key) && heads.get(index).is_some() {
            return Err(PrepError::Invalid);
        }
        let index_in_tip = route_index(route, &leaves, &mut hashes)?;
        let head = state.heads.entry(key).or_insert_with(Head::empty);
        legs.push(update_head(
            side as u8,
            route,
            index_in_tip,
            &tip_tree,
            head,
            &mut heads,
            &statement,
            &commitments,
            (side == 0).then_some(opening),
            &mut hashes,
            rng,
        )?);
        // The recipient account path is taken after the sender update.
    }
    let legs = [&legs[0], &legs[1]];
    spends.insert(spend_index, spend_key, &mut hashes)?;
    let new_root = hashes.hash(&[heads.root, spends.root])?;
    if new_root == old_root {
        return Err(PrepError::Invalid);
    }
    let nullifier = crypto::scalar_hex(commitments.nullifier);
    state.nullifiers.push(nullifier.clone());

    let field = crypto::scalar_text;
    let path = |elements: &[Scalar]| elements.iter().copied().map(field).collect::<Vec<_>>();
    let public_pairs = [
        ("memoCommitments", legs.map(|leg| leg.memo.commitment)),
        (
            "successorPortfolioRoots",
            legs.map(|leg| leg.next_portfolio),
        ),
        ("successorBalanceX", legs.map(|leg| leg.successor.x)),
        ("successorBalanceY", legs.map(|leg| leg.successor.y)),
        (
            "encryptedBlindingDeltas",
            legs.map(|leg| leg.cipher.encrypted),
        ),
        ("deltaEphemeralPublicX", legs.map(|leg| leg.cipher.public.x)),
        ("deltaEphemeralPublicY", legs.map(|leg| leg.cipher.public.y)),
    ];
    let public_scalars = [
        ("oldGlobalRoot", old_root),
        ("newGlobalRoot", new_root),
        ("tipRouteRoot", tip_root),
        ("rootSequence", input.root_sequence.into()),
        ("deploymentCommitment", statement.deployment),
        ("assetId", statement.token_id.into()),
        ("validAfterSlot", statement.valid_after.into()),
        ("expiresAtSlot", statement.expires_at.into()),
        ("amountCommitment", commitments.amount),
        ("authorizationCommitment", commitments.authorization),
        ("actionCommitment", commitments.action),
        ("nullifier", commitments.nullifier),
    ];
    let mut public_inputs = Vec::with_capacity(26);
    let mut witness = json!({
        "amount": statement.amount.to_string(),
        "amountBlinding": field(statement.amount_blinding),
        "nonce": field(statement.nonce),
        "nullifierSiblings": path(&nullifier_path),
        "lookup": routes.each_ref().map(|route| field(route.lookup)),
        "routeKeys": routes.each_ref().map(|route| field(route.key)),
        "policies": routes.each_ref().map(|route| field(route.policy)),
        "scanX": routes.each_ref().map(|route| field(route.scan.x)),
        "scanY": routes.each_ref().map(|route| field(route.scan.y)),
        "routeIndices": legs.map(|leg| leg.route_index.to_string()),
        "routeSiblings": legs.map(|leg| path(&leg.route_path)),
        "sequences": legs.map(|leg| leg.sequence.to_string()),
        "priorMemos": legs.map(|leg| field(leg.previous_memo)),
        "priorActions": legs.map(|leg| field(leg.previous_action)),
        "priorPortfolios": legs.map(|leg| field(leg.previous_portfolio)),
        "firstTokens": legs.map(|leg| u8::from(leg.first_token).to_string()),
        "portfolioSiblings": legs.map(|leg| path(&leg.portfolio_path)),
        "priorBalanceX": legs.map(|leg| field(leg.prior.x)),
        "priorBalanceY": legs.map(|leg| field(leg.prior.y)),
        "oldBalances": legs.map(|leg| leg.old_balance.to_string()),
        "oldBlindings": legs.map(|leg| field(leg.old_blinding)),
        "newBalances": legs.map(|leg| leg.new_balance.to_string()),
        "newBlindings": legs.map(|leg| field(leg.new_blinding)),
        "blindingDeltas": legs.map(|leg| field(leg.delta)),
        "blindingCarries": legs.map(|leg| field(leg.carry)),
        "accountSiblings": legs.map(|leg| path(&leg.account_path)),
        "deltaEphemeralScalars": legs.map(|leg| field(leg.cipher.scalar)),
        "sharedXReductions": legs.map(|leg| field(leg.cipher.reduction)),
        "sharedXCarries": legs.map(|leg| field(leg.cipher.shared_carry)),
        "encryptedDeltaCarries": legs.map(|leg| field(leg.cipher.encrypted_carry)),
    });
    for (name, value) in public_scalars {
        public_inputs.push(crypto::scalar_hex(value));
        witness[name] = json!(field(value));
    }
    for (name, values) in public_pairs {
        public_inputs.extend(values.map(crypto::scalar_hex));
        witness[name] = json!(values.map(field));
    }
    let root = crypto::scalar_hex(new_root);
    let transition = json!({
        "memoPayloads": legs.map(|leg| leg.memo.payload.as_str()),
        "tokenId": statement.token_id,
        "amountCommitment": crypto::scalar_hex(commitments.amount),
        "authorizationCommitment": authorization,
        "actionCommitment": crypto::scalar_hex(commitments.action),
        "nullifier": nullifier,
        "previousTcapRoot": input.old_root,
        "newTcapRoot": root,
        "tcapRootSequence": next_root_sequence.to_string(),
        "validAfterSlot": input.valid_after_slot,
        "expiresAtSlot": input.expires_at_slot,
        "deploymentCommitment": input.deployment_commitment,
    });
    Ok(Prepared {
        public_inputs,
        memo_commitments: legs
            .map(|leg| crypto::scalar_hex(leg.memo.commitment))
            .to_vec(),
        transition,
        witness,
        candidate: Some(Candidate { root, state }),
        opening: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preparation::application::state::{State, path_root};
    use ed25519_dalek::{Signer, SigningKey};
    use rand::{SeedableRng, rngs::StdRng};
    use serde_json::Value;
    use std::collections::HashMap;
    use std::fs;
    use tempfile::TempDir;

    struct Fixture {
        directory: TempDir,
        input: Inputs,
        snapshots: Snapshots,
        sender_key: String,
        recipient_key: String,
    }

    fn fixture(amount: u64, spent: bool) -> Fixture {
        let directory = tempfile::tempdir().unwrap();
        let snapshots = Snapshots::open(directory.path().to_owned()).unwrap();
        let signing_key = SigningKey::from_bytes(&[19; 32]);
        let owner = signing_key.verifying_key().to_bytes();
        let owner_hash = hex::encode(crypto::sha(&[&owner]));
        let mut hashes = Hashes::new().unwrap();
        let mut heads = HashMap::new();
        let mut leaves = HashMap::new();
        let mut state = State {
            version: 1,
            heads: Default::default(),
            nullifiers: Vec::new(),
        };
        let mut routes = Vec::new();
        let mut route_keys = Vec::new();
        let record_keys = [
            "e2f2ae0a6abc4e71a884a961c500515f58e30b6aa582dd8db6a65945e08d2d76",
            "6a493210f7499cd17fecb510ae0cea23a110e8d5b901f8acadd3095c73a3b919",
        ];
        for (side, ((balance, blinding), record_key)) in [(100u128, 17u64), (25, 23)]
            .into_iter()
            .zip(record_keys)
            .enumerate()
        {
            let side = side as u64;
            let record_key = crypto::raw::<32>(record_key).unwrap();
            let scan = BASE.mul(&(3 + side).into()).unwrap();
            let route = json!({
                "lookupCommitment": crypto::scalar_hex((40u64 + side).into()),
                "gpruElgamalKeyCommitment": hex::encode(crypto::sha(&[b"TSN_GPRU_ELGAMAL_KEY_COMMITMENT_V1\0", &[1], &record_key])),
                "gpruBalanceScanPublicKeyX": crypto::scalar_hex(scan.x),
                "gpruBalanceScanPublicKeyY": crypto::scalar_hex(scan.y),
                "policyCommitment": crypto::scalar_hex((50u64 + side).into()),
                "gpruElgamalPublicKey": hex::encode(record_key),
                "ownerPubkeyHash": owner_hash,
            });
            let typed: Route = serde_json::from_value(route.clone()).unwrap();
            let fields = typed.fields().unwrap();
            leaves.insert(side.into(), fields.leaf(&mut hashes).unwrap());
            let key = crypto::scalar_hex(fields.key);
            let mut head = Head::empty();
            head.sequence = (2 + side).to_string();
            head.memo_commitment = crypto::scalar_hex((101 + side).into());
            head.action_commitment = crypto::scalar_hex((201 + side).into());
            head.portfolio.insert(
                "1".into(),
                balance_point(balance, blinding.into()).unwrap().into(),
            );
            head.portfolio.insert(
                "7".into(),
                balance_point((9 + side).into(), (31 + side).into())
                    .unwrap()
                    .into(),
            );
            let portfolio_root = head.portfolio_tree(&mut hashes).unwrap().root;
            let leaf = hashes
                .hash(&[
                    fields.key,
                    (2 + side).into(),
                    (101 + side).into(),
                    (201 + side).into(),
                    portfolio_root,
                ])
                .unwrap();
            heads.insert(crypto::index(fields.key), leaf);
            state.heads.insert(key, head);
            route_keys.push(fields.key);
            routes.push(route);
        }
        let statement = Statement {
            token_id: 1,
            amount,
            nonce: 789u64.into(),
            amount_blinding: 456u64.into(),
            deployment: 12u64.into(),
            valid_after: 10,
            expires_at: 200,
        };
        let commitments = statement
            .commitments(route_keys[0], route_keys[1], &mut hashes)
            .unwrap();
        let mut spends = HashMap::new();
        if spent {
            let key = hashes.hash(&[commitments.nullifier]).unwrap();
            spends.insert(crypto::index(key), key);
            state
                .nullifiers
                .push(crypto::scalar_hex(commitments.nullifier));
        }
        let state_root = Sparse::new(128, heads, &mut hashes).unwrap().root;
        let spend_root = Sparse::new(128, spends, &mut hashes).unwrap().root;
        let tip_values = [0, 1].map(|side| crypto::scalar_text(leaves[&side]));
        let tip_root = crypto::scalar_hex(Sparse::new(32, leaves, &mut hashes).unwrap().root);
        let old_root = crypto::scalar_hex(hashes.hash(&[state_root, spend_root]).unwrap());
        fs::write(
            directory.path().join(format!("tcap-{old_root}.json")),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        fs::write(
            directory.path().join(format!("tip-{tip_root}.json")),
            json!({"version": 1, "leaves": tip_values}).to_string(),
        )
        .unwrap();
        let authorization = crypto::scalar_hex(commitments.authorization);
        let sender_key = crypto::scalar_hex(route_keys[0]);
        let sender = &state.heads[&sender_key];
        let approval_signature = signing_key.sign(
            format!(
                "TSN TIN Balance Payment Approval\n---\n\
             Purpose: Approve the amount and recipient bound to this payment commitment\n\
             Payment Commitment: {authorization}\nDomain: ...d772e0a4"
            )
            .as_bytes(),
        );
        let route_key_commitment = routes[0]["gpruElgamalKeyCommitment"].as_str().unwrap();
        let opening_digest = crypto::sha(&[format!(
            "0\n{authorization}\n{route_key_commitment}\n1\n2\n{}\n100\n17",
            sender.memo_commitment
        )
        .as_bytes()]);
        let opening_signature = signing_key.sign(
            format!(
                "TSN Sender Balance Verification\n---\n\
             Purpose: Share my sender balance opening with TSN Node to verify this payment\n\
             Payment Commitment: {authorization}\nAsset ID: 1\nSender Head Sequence: 2\n\
             Opening Digest: {}\nDomain: ...d772e0a4",
                hex::encode(opening_digest)
            )
            .as_bytes(),
        );
        let input: Inputs = serde_json::from_value(json!({
            "oldRoot": old_root, "tipRoot": tip_root, "rootSequence": 12, "currentSlot": 50,
            "tokenId": 1, "senderRoute": routes[0], "recipientRoute": routes[1],
            "amountBaseUnits": amount.to_string(), "nonce": "789", "amountBlinding": "456",
            "deploymentCommitment": crypto::scalar_hex(statement.deployment),
            "expectedDeploymentCommitment": crypto::scalar_hex(statement.deployment),
            "validAfterSlot": "10", "expiresAtSlot": "200",
            "approval": {"ownerPublicKey": hex::encode(owner), "signature": hex::encode(approval_signature.to_bytes())},
            "senderOpening": {
                "version": 1, "recordType": "tsn-gpru-tin-debit-opening-v1", "leg": 0,
                "authorizationCommitment": authorization, "routeKeyCommitment": route_key_commitment,
                "tokenId": 1, "sequence": sender.sequence, "previousMemoCommitment": sender.memo_commitment,
                "balance": "100", "blinding": "17", "ownerPublicKey": hex::encode(owner),
                "signature": hex::encode(opening_signature.to_bytes()),
            },
            "reserve": {"assetId": 1, "actualAssets": 1000, "pendingLiabilities": 0,
                "settledConfidentialLiabilities": 500, "authorizedWithdrawalLiabilities": 0,
                "reservedRefundLiabilities": 0, "transferPending": 0}
        })).unwrap();
        Fixture {
            directory,
            input,
            snapshots,
            sender_key,
            recipient_key: crypto::scalar_hex(route_keys[1]),
        }
    }

    fn leg_path(witness: &Value, side: usize) -> Vec<Scalar> {
        witness["accountSiblings"][side]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| crypto::field_value(v).unwrap())
            .collect()
    }

    #[test]
    fn prepares_consent_bound_debit_against_intermediate_head_root() {
        let Fixture {
            input,
            snapshots,
            sender_key,
            recipient_key,
            directory: _directory,
        } = fixture(30, false);
        // Pins generated by the existing Python preparation and Ed25519 signer.
        assert_eq!(
            input.tip_root,
            "0224fdf11e6072169cc49d99b4160324a8623be5a41d1b173c0394031c567811"
        );
        assert_eq!(
            input.old_root,
            "23367917b52556f0a787759ba608e7d3ca481f56541d542338cb80f03618f51a"
        );
        assert_eq!(
            input.approval.signature,
            "d7389c6e3e85d551c584f93a5f362cdd61e2f911f91a0d0208777707c18224b103be9adfb9c9178bcee726862ad96d7695ec8a5e9dd61342de3ee2e3f00b5807"
        );
        assert_eq!(
            input.sender_opening.signature,
            "51d5c9f914b334a126d8bf3233fd805e3420f6c2830c10c645560271fea548dd6cc8704d6b8c3c728dd1bb25016d90bcaada06c816e70fc147f230a2a145b703"
        );
        let old_root = crypto::hex_field(&input.old_root).unwrap();
        let prior = snapshots.state(&input.old_root).unwrap();
        let mut hashes = Hashes::new().unwrap();
        let (mut heads, _) = prior.trees(old_root, &mut hashes).unwrap();
        let recipient_index = crypto::index(crypto::hex_field(&recipient_key).unwrap());
        let sender_key = crypto::hex_field(&sender_key).unwrap();
        let original_recipient_path = heads.siblings(recipient_index);
        let prepared = prepare(input, &snapshots, &mut StdRng::seed_from_u64(42)).unwrap();
        assert_eq!(prepared.public_inputs.len(), 26);
        assert_eq!(
            &prepared.public_inputs[8..12],
            [
                "22cd7d1824d687d7b8529948b96894952b3b2c67d7c396e4922f17b87e6102e9",
                "1758403d23dbbb5fc811f7d70bcb115a3e1331415d5849541fff266f35376128",
                "0060a7702b681f188a3b63f53b8bfd17c5c29b4bb06cadd13a8487867da96466",
                "0c6373159de4379b8b9fc9012597f0fb0cc4bfd93895396db482166db195e353",
            ]
        );
        assert_eq!(prepared.public_inputs[12..14], prepared.memo_commitments);
        assert_eq!(prepared.witness["oldBalances"], json!(["100", "0"]));
        assert_eq!(prepared.witness["newBalances"], json!(["70", "0"]));
        assert_eq!(prepared.transition["tcapRootSequence"], "13");
        let candidate = prepared.candidate.as_ref().unwrap();
        let new_root = crypto::hex_field(&candidate.root).unwrap();
        candidate.state.trees(new_root, &mut hashes).unwrap();
        assert_eq!(
            candidate.state.nullifiers,
            vec![prepared.public_inputs[11].clone()]
        );
        let sender_leaf = hashes
            .hash(&[
                sender_key,
                3u64.into(),
                crypto::hex_field(&prepared.public_inputs[12]).unwrap(),
                crypto::hex_field(&prepared.public_inputs[10]).unwrap(),
                crypto::hex_field(&prepared.public_inputs[14]).unwrap(),
            ])
            .unwrap();
        let sender_index = crypto::index(sender_key);
        let after_sender = path_root(
            sender_leaf,
            sender_index,
            &leg_path(&prepared.witness, 0),
            &mut hashes,
        )
        .unwrap();
        heads
            .insert(sender_index, sender_leaf, &mut hashes)
            .unwrap();
        assert_eq!(heads.root, after_sender);
        let recipient_path = leg_path(&prepared.witness, 1);
        assert_eq!(recipient_path, heads.siblings(recipient_index));
        assert_ne!(recipient_path, original_recipient_path);
    }

    #[test]
    fn rejects_changed_approval_and_opening_underflow_and_replayed_nullifier() {
        let reject = |mut fixture: Fixture, change: fn(&mut Inputs)| {
            change(&mut fixture.input);
            assert!(matches!(
                prepare(
                    fixture.input,
                    &fixture.snapshots,
                    &mut StdRng::seed_from_u64(42)
                ),
                Err(PrepError::Invalid)
            ));
        };
        reject(fixture(30, false), |input| {
            input.amount_base_units = "31".into()
        });
        reject(fixture(30, false), |input| {
            input.sender_opening.previous_memo_commitment = "00".repeat(32)
        });
        reject(fixture(30, false), |input| {
            input.sender_opening.balance = "101".into()
        });
        reject(fixture(30, false), |input| {
            input.reserve.actual_assets = 499
        });
        reject(fixture(101, false), |_| {});
        reject(fixture(30, true), |_| {});
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[tokio::test]
    #[ignore = "requires the retained development artifacts and Node.js"]
    async fn proves_prepared_debit_with_retained_artifacts() {
        let Fixture {
            input,
            snapshots,
            directory: _directory,
            ..
        } = fixture(30, false);
        let result = prepare(input, &snapshots, &mut StdRng::seed_from_u64(42)).unwrap();
        super::super::tests::verify_with_retained_artifacts(
            crate::workflows::Workflow::Debit,
            &result,
        )
        .await;
    }
}
