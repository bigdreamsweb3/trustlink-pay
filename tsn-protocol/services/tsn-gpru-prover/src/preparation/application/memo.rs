use super::PrepError;
use super::crypto::{self, Result, Scalar};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use crypto_secretbox::{KeyInit, Nonce, XSalsa20Poly1305, aead::AeadInPlace};
use curve25519_dalek::{
    constants::RISTRETTO_BASEPOINT_COMPRESSED,
    ristretto::{CompressedRistretto, RistrettoPoint},
    scalar::Scalar as CurveScalar,
    traits::IsIdentity,
};
use flate2::{Compression, write::ZlibEncoder};
use rand::RngCore;
use serde_json::{Value, json};
use sha3::Sha3_512;
use std::io::Write;

pub struct Memo {
    pub payload: String,
    pub commitment: Scalar,
    pub extra: Value,
}

fn encrypt(record_key: [u8; 32], record: &mut [u8], rng: &mut impl RngCore) -> Result<Encrypted> {
    let owner = CompressedRistretto(record_key)
        .decompress()
        .ok_or(PrepError::Invalid)?;
    if owner.is_identity() {
        return Err(PrepError::Invalid);
    }
    let scalar = CurveScalar::from_bytes_mod_order_wide(&crypto::bytes::<64>(rng)?);
    if scalar == CurveScalar::ZERO {
        return Err(PrepError::Unavailable);
    }
    let shared = (scalar * owner).compress().to_bytes();
    let generator =
        RistrettoPoint::hash_from_bytes::<Sha3_512>(RISTRETTO_BASEPOINT_COMPRESSED.as_bytes());
    let ephemeral = (scalar * generator).compress().to_bytes();
    let dna: [u8; 32] = crypto::bytes(rng)?;
    let nonce: [u8; 24] = crypto::bytes(rng)?;
    if dna == [0; 32] {
        return Err(PrepError::Unavailable);
    }
    let key = crypto::sha(&[
        b"DBRIX_GPRU_TRANSACTION_RECORD_KEY_V1\0",
        &shared,
        &dna,
        &ephemeral,
    ]);
    let cipher = XSalsa20Poly1305::new_from_slice(&key).map_err(|_| PrepError::Invalid)?;
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&nonce), b"", record)
        .map_err(|_| PrepError::Invalid)?;
    let ciphertext = [tag.as_slice(), record].concat();
    Ok(Encrypted {
        dna,
        ephemeral,
        nonce,
        ciphertext,
    })
}

struct Encrypted {
    dna: [u8; 32],
    ephemeral: [u8; 32],
    nonce: [u8; 24],
    ciphertext: Vec<u8>,
}

pub enum BalanceAction {
    Debit(u8),
    Exit,
}

pub fn credit(
    record: Value,
    header: [Scalar; 7],
    record_key: [u8; 32],
    rng: &mut impl RngCore,
) -> Result<Memo> {
    let mut plain = vec![2u8];
    serde_json::to_writer(&mut plain, &record).map_err(|_| PrepError::Invalid)?;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(&plain).map_err(|_| PrepError::Invalid)?;
    let compressed = encoder.finish().map_err(|_| PrepError::Invalid)?;
    let use_compression = compressed.len() < plain.len();
    if use_compression {
        plain = compressed;
    }
    let encrypted = encrypt(record_key, &mut plain, rng)?;
    let dna = hex::encode(encrypted.dna);
    let ephemeral = hex::encode(encrypted.ephemeral);
    let mut document = json!({
        "version": 1, "algorithm": "dbrix-core-secretbox-v1",
        "dna": dna, "recordEphemeralPublicKey": ephemeral,
        "data": STANDARD.encode(encrypted.ciphertext), "nonce": STANDARD.encode(encrypted.nonce),
    });
    if use_compression {
        document["compression"] = json!("deflate");
    }
    let encoded = serde_json::to_vec(&document).map_err(|_| PrepError::Invalid)?;
    let memo_body_payload = URL_SAFE_NO_PAD.encode(encoded);
    let slots: Vec<_> = memo_body_payload
        .as_bytes()
        .chunks(32)
        .map(|slot| format!("{:=<32}", std::str::from_utf8(slot).expect("base64 ASCII")))
        .collect();
    let header = header.map(crypto::scalar_hex).join(":");
    let payload = format!("TSN_GPRU_HEAD_V1:{header}:{memo_body_payload}");
    let digest = crypto::sha(&[payload.as_bytes()]);
    let commitment = crypto::reduce(&digest);
    let extra = json!({
        "memoBodyPayload": memo_body_payload, "memoPayload": payload, "memoLedgerSlots": slots,
        "memoCommitment": hex::encode(digest), "memoCommitmentField": crypto::scalar_hex(commitment),
        "memoDocument": document, "recordEphemeralPublicKey": ephemeral, "dna": dna,
    });
    Ok(Memo {
        payload,
        commitment,
        extra,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn balance_action(
    record_key: [u8; 32],
    action: BalanceAction,
    next_sequence: u64,
    previous_memo: Scalar,
    token_id: u32,
    amount: u64,
    amount_blinding: Scalar,
    header: [Scalar; 7],
    rng: &mut impl RngCore,
) -> Result<Memo> {
    let (tag, leg) = match action {
        BalanceAction::Debit(leg) => ("TSN_GPRU_TIN_DEBIT_MEMO_V1", leg),
        BalanceAction::Exit => ("TSN_GPRU_TIN_EXIT_MEMO_V1", 0),
    };
    let mut plain = vec![1, leg];
    plain.extend_from_slice(&next_sequence.to_le_bytes());
    plain.extend_from_slice(&crypto::field_bytes(previous_memo));
    plain.extend_from_slice(&token_id.to_le_bytes());
    plain.extend_from_slice(&amount.to_le_bytes());
    plain.extend_from_slice(&crypto::field_bytes(amount_blinding));
    let encrypted = encrypt(record_key, &mut plain, rng)?;
    let mut binary = vec![1, leg];
    for field in header {
        binary.extend_from_slice(&crypto::field_bytes(field));
    }
    binary.extend_from_slice(&encrypted.dna);
    binary.extend_from_slice(&encrypted.ephemeral);
    binary.extend_from_slice(&encrypted.nonce);
    binary.extend_from_slice(&encrypted.ciphertext);
    if binary.len() != 416 {
        return Err(PrepError::Invalid);
    }
    let payload = format!("{tag}:{}", URL_SAFE_NO_PAD.encode(binary));
    let commitment = crypto::reduce(&crypto::sha(&[payload.as_bytes()]));
    Ok(Memo {
        payload,
        commitment,
        extra: Value::Null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crypto_secretbox::Tag;
    use flate2::read::ZlibDecoder;
    use rand::{SeedableRng, rngs::StdRng};
    use std::io::Read;

    fn key_and_owner() -> ([u8; 32], CurveScalar) {
        let secret = CurveScalar::from(19u64);
        let generator = RistrettoPoint::from_uniform_bytes(
            &<Sha3_512 as sha3::Digest>::digest(RISTRETTO_BASEPOINT_COMPRESSED.as_bytes()).into(),
        );
        ((generator * secret).compress().to_bytes(), secret)
    }

    fn decrypt(
        secret: CurveScalar,
        dna: &[u8],
        ephemeral: &[u8],
        nonce: &[u8],
        cipher: &[u8],
    ) -> Vec<u8> {
        let ephemeral_point = CompressedRistretto(ephemeral.try_into().unwrap())
            .decompress()
            .unwrap();
        let shared = (ephemeral_point * secret).compress().to_bytes();
        let key = crypto::sha(&[
            b"DBRIX_GPRU_TRANSACTION_RECORD_KEY_V1\0",
            &shared,
            dna,
            ephemeral,
        ]);
        let (tag, ciphertext) = cipher.split_at(16);
        let mut plain = ciphertext.to_vec();
        XSalsa20Poly1305::new((&key).into())
            .decrypt_in_place_detached(
                Nonce::from_slice(nonce),
                b"",
                &mut plain,
                Tag::from_slice(tag),
            )
            .unwrap();
        plain
    }

    #[test]
    fn credit_head_memo_recovers_typed_owner_record() {
        let (key, owner_secret) = key_and_owner();
        let mut rng = StdRng::seed_from_u64(8);
        let record = json!({"amountBaseUnits":"100","version":2,"recordType":"tsn-gpru-balance-action-v2",
            "amountCommitment":"da".repeat(32),"amountBlinding":"b1".repeat(32)});
        let header = [1u64, 2, 3, 4, 5, 6, 7].map(Scalar::from);
        let memo = credit(record.clone(), header, key, &mut rng).unwrap();
        let parts: Vec<_> = memo.payload.split(':').collect();
        assert_eq!(parts[0], "TSN_GPRU_HEAD_V1");
        assert_eq!(&parts[1..8], header.map(crypto::scalar_hex));
        let envelope: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[8]).unwrap()).unwrap();
        assert_eq!(envelope, memo.extra["memoDocument"]);
        let decoded = |name: &str| hex::decode(envelope[name].as_str().unwrap()).unwrap();
        let from_base64 = |name: &str| STANDARD.decode(envelope[name].as_str().unwrap()).unwrap();
        let mut plain = decrypt(
            owner_secret,
            &decoded("dna"),
            &decoded("recordEphemeralPublicKey"),
            &from_base64("nonce"),
            &from_base64("data"),
        );
        if envelope["compression"] == "deflate" {
            let mut decompressed = Vec::new();
            ZlibDecoder::new(plain.as_slice())
                .read_to_end(&mut decompressed)
                .unwrap();
            plain = decompressed;
        }
        assert_eq!(plain[0], 2);
        assert_eq!(
            serde_json::from_slice::<Value>(&plain[1..]).unwrap(),
            record
        );
        assert_eq!(
            memo.commitment,
            crypto::reduce(&crypto::sha(&[memo.payload.as_bytes()]))
        );
    }

    #[test]
    fn debit_and_exit_memos_recover_existing_binary_fields() {
        let (key, owner_secret) = key_and_owner();
        let mut rng = StdRng::seed_from_u64(9);
        let header = [1u64, 2, 3, 4, 5, 6, 7].map(Scalar::from);
        for (action, prefix, leg) in [
            (BalanceAction::Debit(1), "TSN_GPRU_TIN_DEBIT_MEMO_V1:", 1),
            (BalanceAction::Exit, "TSN_GPRU_TIN_EXIT_MEMO_V1:", 0),
        ] {
            let memo = balance_action(
                key,
                action,
                8,
                9u64.into(),
                7,
                123,
                10u64.into(),
                header,
                &mut rng,
            )
            .unwrap();
            let binary = URL_SAFE_NO_PAD
                .decode(memo.payload.strip_prefix(prefix).unwrap())
                .unwrap();
            assert_eq!(binary.len(), 416);
            assert_eq!(&binary[..2], &[1, leg]);
            assert_eq!(&binary[2..226], header.map(crypto::field_bytes).concat());
            let plain = decrypt(
                owner_secret,
                &binary[226..258],
                &binary[258..290],
                &binary[290..314],
                &binary[314..],
            );
            assert_eq!(&plain[..2], &[1, leg]);
            assert_eq!(&plain[2..10], &8u64.to_le_bytes());
            assert_eq!(&plain[10..42], &crypto::field_bytes(9u64.into()));
            assert_eq!(&plain[42..46], &7u32.to_le_bytes());
            assert_eq!(&plain[46..54], &123u64.to_le_bytes());
            assert_eq!(&plain[54..], &crypto::field_bytes(10u64.into()));
        }
    }
}
