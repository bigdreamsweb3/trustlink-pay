use crate::authorization::valid_id;
use crate::engine::{scalar_bytes, validate_public_inputs};
use ark_bn254::Fr;
use light_poseidon::{Poseidon, PoseidonBytesHasher};
use num_bigint::BigUint;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

const FIELD_BYTES: usize = 32;
const MAX_CREDITS: usize = 64;
const CREDIT_AMOUNT_DOMAIN: &str = "1880519585059740412114005250091737410720192050";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Capture {
    pub(super) address: String,
    pub(super) seed: String,
    pub(super) digest: String,
    pub(super) count: usize,
    pub(super) token_id: u32,
    pub(super) credits: Vec<Credit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Credit {
    pub(super) sequence: u64,
    pub(super) epoch: String,
    pub(super) amount_commitment: String,
    pub(super) nullifier: String,
    pub(super) opening: Opening,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Opening {
    pub(super) version: u8,
    pub(super) token_id: u32,
    pub(super) amount: String,
    pub(super) blinding: String,
    pub(super) nullifier: String,
}

fn parse_hex(value: &str) -> Option<[u8; FIELD_BYTES]> {
    validate_public_inputs(&[value.to_owned()]).ok()?;
    hex::decode(value).ok()?.try_into().ok()
}

fn pad_field(value: u64) -> [u8; FIELD_BYTES] {
    let mut result = [0; FIELD_BYTES];
    result[24..].copy_from_slice(&value.to_be_bytes());
    result
}

fn decimal(value: &[u8; FIELD_BYTES]) -> String {
    BigUint::from_bytes_be(value).to_string()
}

/// Reconstruct the credentialed credit transcript from its committed openings.
/// The caller's approved public vector remains authoritative.
pub(super) fn prepare(capture: Capture, expected: &[String]) -> Option<Value> {
    let (witness, approved) = derive(capture)?;
    (expected == approved).then_some(witness)
}

pub(super) fn derive(mut capture: Capture) -> Option<(Value, [String; 5])> {
    if !valid_id(&capture.address)
        || !(2..=MAX_CREDITS).contains(&capture.count)
        || capture.credits.len() != capture.count
        || capture.token_id == 0
    {
        return None;
    }
    let seed = parse_hex(&capture.seed)?;
    let expected_digest = parse_hex(&capture.digest)?;
    let domain = scalar_bytes(CREDIT_AMOUNT_DOMAIN).ok()?;
    let token = pad_field(capture.token_id.into());
    let mut opening_hash = Poseidon::<Fr>::new_circom(5).ok()?;
    let mut transcript_hash = Poseidon::<Fr>::new_circom(3).ok()?;

    capture
        .credits
        .sort_unstable_by_key(|credit| credit.sequence);
    let mut prior_sequence = None;
    let mut seen_nullifiers = HashSet::new();
    let mut digest = seed;
    let mut total = 0u64;
    let mut amounts = Vec::with_capacity(MAX_CREDITS);
    let mut blindings = Vec::with_capacity(MAX_CREDITS);
    let mut nullifiers = Vec::with_capacity(MAX_CREDITS);

    for credit in capture.credits {
        let opening = credit.opening;
        let amount = opening.amount.parse::<u64>().ok()?;
        let blinding = scalar_bytes(&opening.blinding).ok()?;
        let nullifier = parse_hex(&credit.nullifier)?;
        if prior_sequence == Some(credit.sequence)
            || !seen_nullifiers.insert(nullifier)
            || nullifier == [0; FIELD_BYTES]
            || credit.epoch != capture.address
            || opening.version != 2
            || opening.token_id != capture.token_id
            || opening.nullifier != credit.nullifier
            || amount == 0
            || amount.to_string() != opening.amount
            || blinding == [0; FIELD_BYTES]
        {
            return None;
        }
        prior_sequence = Some(credit.sequence);
        let amount_field = pad_field(amount);
        let commitment = opening_hash
            .hash_bytes_be(&[&domain, &token, &amount_field, &blinding, &nullifier])
            .ok()?;
        if commitment != parse_hex(&credit.amount_commitment)? {
            return None;
        }
        digest = transcript_hash
            .hash_bytes_be(&[&digest, &commitment, &nullifier])
            .ok()?;
        total = total.checked_add(amount)?;
        amounts.push(opening.amount);
        blindings.push(opening.blinding);
        nullifiers.push(decimal(&nullifier));
    }
    if digest != expected_digest {
        return None;
    }
    let approved = [
        seed,
        digest,
        pad_field(total),
        pad_field(capture.count as u64),
        token,
    ]
    .map(hex::encode);
    for values in [&mut amounts, &mut blindings, &mut nullifiers] {
        values.resize(MAX_CREDITS, "0".to_owned());
    }
    Some((
        json!({
            "seed": decimal(&seed), "digest": decimal(&digest), "total": total.to_string(),
            "count": capture.count.to_string(), "tokenId": capture.token_id.to_string(),
            "amounts": amounts, "blindings": blindings, "nullifiers": nullifiers,
        }),
        approved,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KNOWN_DIGEST: &str =
        "10819917249663161055459949016909204880565311714780388689338783960405300005690";

    fn fixture() -> (Capture, [String; 5]) {
        let domain = scalar_bytes(CREDIT_AMOUNT_DOMAIN).unwrap();
        let digest = scalar_bytes(KNOWN_DIGEST).unwrap();
        let mut poseidon = Poseidon::<Fr>::new_circom(5).unwrap();
        let f = pad_field;
        let credits =
            [(2, 400, 22, 32), (1, 100, 21, 31)].map(|(sequence, amount, blinding, n)| {
                let nullifier = hex::encode(f(n));
                let commitment = poseidon
                    .hash_bytes_be(&[&domain, &f(7), &f(amount), &f(blinding), &f(n)])
                    .unwrap();
                Credit {
                    sequence,
                    epoch: "synthetic-epoch".into(),
                    amount_commitment: hex::encode(commitment),
                    nullifier: nullifier.clone(),
                    opening: Opening {
                        version: 2,
                        token_id: 7,
                        amount: amount.to_string(),
                        blinding: blinding.to_string(),
                        nullifier,
                    },
                }
            });
        let capture = Capture {
            address: "synthetic-epoch".into(),
            seed: hex::encode(f(19)),
            digest: hex::encode(digest),
            count: 2,
            token_id: 7,
            credits: Vec::from(credits),
        };
        (
            capture,
            [f(19), digest, f(500), f(2), f(7)].map(hex::encode),
        )
    }

    #[test]
    fn prepares_the_retained_two_credit_witness() {
        let (capture, expected) = fixture();
        let witness = prepare(capture, &expected).unwrap();
        let mut amounts = vec!["0"; MAX_CREDITS];
        amounts[..2].copy_from_slice(&["100", "400"]);
        let mut blindings = vec!["0"; MAX_CREDITS];
        blindings[..2].copy_from_slice(&["21", "22"]);
        let mut nullifiers = vec!["0"; MAX_CREDITS];
        nullifiers[..2].copy_from_slice(&["31", "32"]);
        assert_eq!(
            witness,
            json!({
                "seed": "19", "digest": KNOWN_DIGEST, "total": "500", "count": "2",
                "tokenId": "7", "amounts": amounts, "blindings": blindings, "nullifiers": nullifiers,
            })
        );
    }

    #[test]
    fn rejects_unapproved_total_and_changed_credit_or_opening() {
        let (capture, mut expected) = fixture();
        expected[2] = hex::encode(pad_field(499));
        assert!(prepare(capture, &expected).is_none());
        let (mut capture, expected) = fixture();
        capture.credits[0].opening.amount = "399".into();
        assert!(prepare(capture, &expected).is_none());
        let (mut capture, expected) = fixture();
        capture.credits.swap(0, 1);
        capture.credits[0].sequence = capture.credits[1].sequence;
        assert!(prepare(capture, &expected).is_none());
    }
}
