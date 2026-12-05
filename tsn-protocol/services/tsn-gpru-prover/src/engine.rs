use std::{io, path::Path, process::Stdio, sync::LazyLock, time::Duration};

use num_bigint::BigUint;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tempfile::TempDir;
use thiserror::Error;
use tokio::{
    fs::{self, File, OpenOptions},
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::{Instant, timeout_at},
};

const FIELD_BYTES: usize = 32;
const SCALAR_MODULUS_HEX: &str = "30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001";
static SCALAR_MODULUS: LazyLock<BigUint> =
    LazyLock::new(|| BigUint::parse_bytes(SCALAR_MODULUS_HEX.as_bytes(), 16).unwrap());
static BASE_MODULUS: LazyLock<BigUint> = LazyLock::new(|| {
    BigUint::parse_bytes(
        b"30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47",
        16,
    )
    .unwrap()
});

const MAX_PUBLIC_INPUTS: usize = 26;
const MAX_WITNESS_JSON_BYTES: usize = 256 * 1024;
const MAX_NATIVE_WITNESS_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PROVER_OUTPUT_BYTES: usize = 16 * 1024;
const WTNS_HEADER_BYTES: usize = 76;

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("native proving requires x86-64 Linux")]
    UnsupportedHost,
    #[error("invalid approved public inputs")]
    InvalidStatement,
    #[error("invalid prepared witness input")]
    InvalidWitnessInput,
    #[error("proof engine files are unavailable")]
    FilesUnavailable,
    #[error("proof engine deadline exceeded")]
    Timeout,
    #[error("native witness calculator failed")]
    WitnessFailed,
    #[error("invalid native witness output")]
    InvalidWitnessOutput,
    #[error("proving output differs from approved public inputs")]
    StatementMismatch,
    #[error("Rapidsnark execution failed")]
    RapidsnarkFailed,
    #[error("invalid Groth16 proof output")]
    InvalidProof,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SerializedProof {
    pub public_inputs: Vec<String>,
    pub proof_a: String,
    pub proof_b: String,
    pub proof_c: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RapidsnarkProof {
    protocol: String,
    // The pinned Rapidsnark CLI omits this label. The artifact registry pins BN254.
    curve: Option<String>,
    pi_a: [String; 3],
    pi_b: [[String; 2]; 3],
    pi_c: [String; 3],
}

pub fn validate_public_inputs(expected: &[String]) -> Result<(), EngineError> {
    if expected.is_empty()
        || expected.len() > MAX_PUBLIC_INPUTS
        || expected.iter().any(|value| {
            value.len() != 2 * FIELD_BYTES
                || !value
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || value.as_str() >= SCALAR_MODULUS_HEX
        })
    {
        return Err(EngineError::InvalidStatement);
    }
    Ok(())
}

/// Invoke the verified calculator and proving artifacts from the service's registry.
/// The scratch parent must be writable only by the service or be a sticky temp directory.
pub async fn prove(
    calculator: &Path,
    rapidsnark: &Path,
    zkey: &Path,
    witness: &Value,
    expected_inputs: &[String],
    timeout: Duration,
    scratch_dir: &Path,
) -> Result<SerializedProof, EngineError> {
    if !cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        return Err(EngineError::UnsupportedHost);
    }
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or(EngineError::Timeout)?;
    validate_public_inputs(expected_inputs)?;
    if !witness.is_object() {
        return Err(EngineError::InvalidWitnessInput);
    }
    let calculator = fs::canonicalize(calculator)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    let rapidsnark = fs::canonicalize(rapidsnark)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    let zkey = fs::canonicalize(zkey)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    let scratch_dir = fs::canonicalize(scratch_dir)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    let job = create_job_directory(&scratch_dir).map_err(|_| EngineError::FilesUnavailable)?;
    let input_path = job.path().join("input.json");
    let witness_path = job.path().join("witness.wtns");
    let proof_path = job.path().join("proof.json");
    let public_path = job.path().join("public.json");

    write_witness_input(&input_path, witness).await?;
    run_binary(
        &calculator,
        &[&input_path, &witness_path],
        job.path(),
        deadline,
        EngineError::WitnessFailed,
    )
    .await?;
    fs::remove_file(&input_path)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    check_witness_public_inputs(&witness_path, expected_inputs).await?;
    run_binary(
        &rapidsnark,
        &[&zkey, &witness_path, &proof_path, &public_path],
        job.path(),
        deadline,
        EngineError::RapidsnarkFailed,
    )
    .await?;
    fs::remove_file(&witness_path)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;

    let proof = read_prover_output(&proof_path).await?;
    let public_inputs = read_prover_output(&public_path).await?;
    let result = encode_proof(&proof, &public_inputs, expected_inputs)?;
    if Instant::now() >= deadline {
        return Err(EngineError::Timeout);
    }
    Ok(result)
}

fn create_job_directory(parent: &Path) -> io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("job-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(parent)
}

async fn write_witness_input(path: &Path, witness: &Value) -> Result<(), EngineError> {
    let encoded = serde_json::to_vec(witness).map_err(|_| EngineError::InvalidWitnessInput)?;
    if encoded.len() > MAX_WITNESS_JSON_BYTES {
        return Err(EngineError::InvalidWitnessInput);
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(path)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    // Complete the underlying file write before the external calculator opens it.
    file.write_all(&encoded)
        .await
        .map_err(|_| EngineError::FilesUnavailable)?;
    file.flush()
        .await
        .map_err(|_| EngineError::FilesUnavailable)
}

async fn run_binary(
    binary: &Path,
    args: &[&Path],
    work_dir: &Path,
    deadline: Instant,
    error: EngineError,
) -> Result<(), EngineError> {
    if Instant::now() >= deadline {
        return Err(EngineError::Timeout);
    }
    let mut command = Command::new(binary);
    command
        .args(args)
        .current_dir(work_dir)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    configure_child(&mut command);
    let Ok(child) = command.spawn() else {
        return Err(error);
    };
    let mut child = NativeChild(child);
    match timeout_at(deadline, child.0.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(_) => Err(error),
        Err(_) => {
            child.terminate_group();
            let _ = child.0.kill().await;
            Err(EngineError::Timeout)
        }
    }
}

#[cfg(unix)]
fn configure_child(command: &mut Command) {
    command.process_group(0);
    // Only async-signal-safe operations can run between fork and exec.
    unsafe {
        command.pre_exec(|| {
            let no_core = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::setrlimit(libc::RLIMIT_CORE, &no_core) != 0 {
                return Err(io::Error::last_os_error());
            }
            libc::umask(0o077);
            Ok(())
        });
    }
}

struct NativeChild(tokio::process::Child);

impl NativeChild {
    fn terminate_group(&self) {
        #[cfg(unix)]
        if let Some(group) = self.0.id().and_then(|pid| libc::pid_t::try_from(pid).ok()) {
            // `process_group(0)` makes the unreaped child's PID the group ID. Tokio
            // clears the ID after wait, which prevents signaling a recycled group.
            unsafe { libc::kill(-group, libc::SIGKILL) };
        }
    }
}

impl Drop for NativeChild {
    fn drop(&mut self) {
        self.terminate_group();
    }
}

async fn check_witness_public_inputs(path: &Path, expected: &[String]) -> Result<(), EngineError> {
    let mut file = File::open(path)
        .await
        .map_err(|_| EngineError::InvalidWitnessOutput)?;
    let metadata = file
        .metadata()
        .await
        .map_err(|_| EngineError::InvalidWitnessOutput)?;
    if !metadata.is_file() || metadata.len() > MAX_NATIVE_WITNESS_BYTES {
        return Err(EngineError::InvalidWitnessOutput);
    }
    let mut header = [0; WTNS_HEADER_BYTES];
    file.read_exact(&mut header)
        .await
        .map_err(|_| EngineError::InvalidWitnessOutput)?;
    let u32_at = |offset| u32::from_le_bytes(header[offset..offset + 4].try_into().unwrap());
    let u64_at = |offset| u64::from_le_bytes(header[offset..offset + 8].try_into().unwrap());
    let variables = u32_at(60);
    let data_size = u64::from(variables) * FIELD_BYTES as u64;

    // Circom 2.1.9 emits WTNS v2 with the field header before its witness section.
    if &header[..4] != b"wtns"
        || u32_at(4) != 2
        || u32_at(8) != 2
        || u32_at(12) != 1
        || u64_at(16) != 40
        || u32_at(24) != FIELD_BYTES as u32
        || header[28..60] != SCALAR_MODULUS.to_bytes_le()
        || variables as usize <= expected.len()
        || u32_at(64) != 2
        || u64_at(68) != data_size
        || metadata.len() != WTNS_HEADER_BYTES as u64 + data_size
    {
        return Err(EngineError::InvalidWitnessOutput);
    }
    let mut field = [0; FIELD_BYTES];
    file.read_exact(&mut field)
        .await
        .map_err(|_| EngineError::InvalidWitnessOutput)?;
    if field[0] != 1 || field[1..].iter().any(|byte| *byte != 0) {
        return Err(EngineError::InvalidWitnessOutput);
    }
    for signal in expected {
        file.read_exact(&mut field)
            .await
            .map_err(|_| EngineError::InvalidWitnessOutput)?;
        field.reverse();
        if hex::encode(field) != *signal {
            return Err(EngineError::StatementMismatch);
        }
    }
    Ok(())
}

async fn read_prover_output(path: &Path) -> Result<Vec<u8>, EngineError> {
    let file = File::open(path)
        .await
        .map_err(|_| EngineError::InvalidProof)?;
    let mut bytes = Vec::new();
    file.take((MAX_PROVER_OUTPUT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| EngineError::InvalidProof)?;
    if bytes.len() > MAX_PROVER_OUTPUT_BYTES {
        return Err(EngineError::InvalidProof);
    }
    Ok(bytes)
}

fn encode_proof(
    proof_json: &[u8],
    public_json: &[u8],
    expected: &[String],
) -> Result<SerializedProof, EngineError> {
    let proof: RapidsnarkProof =
        serde_json::from_slice(proof_json).map_err(|_| EngineError::InvalidProof)?;
    let public: Vec<String> =
        serde_json::from_slice(public_json).map_err(|_| EngineError::InvalidProof)?;
    if proof.protocol != "groth16" || proof.curve.as_deref().is_some_and(|curve| curve != "bn128") {
        return Err(EngineError::InvalidProof);
    }
    let public_inputs = public
        .iter()
        .map(|signal| {
            parse_decimal(signal, &SCALAR_MODULUS).map(|value| hex::encode(field_bytes(value)))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if public_inputs != expected {
        return Err(EngineError::StatementMismatch);
    }

    let [[bx_re, bx_im], [by_re, by_im], b_z] = proof.pi_b;
    if b_z != ["1", "0"] {
        return Err(EngineError::InvalidProof);
    }
    let mut b = Vec::with_capacity(4 * FIELD_BYTES);
    // Solana encodes each Fq2 coordinate imaginary limb first.
    for limb in [bx_im, bx_re, by_im, by_re] {
        b.extend(field_bytes(parse_decimal(&limb, &BASE_MODULUS)?));
    }
    Ok(SerializedProof {
        public_inputs,
        // groth16-solana's pairing equation consumes -A.
        proof_a: encode_g1(proof.pi_a, true)?,
        proof_b: hex::encode(b),
        proof_c: encode_g1(proof.pi_c, false)?,
    })
}

fn parse_decimal(input: &str, modulus: &BigUint) -> Result<BigUint, EngineError> {
    if input.is_empty()
        || input.len() > 77
        || (input.starts_with('0') && input.len() > 1)
        || !input.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(EngineError::InvalidProof);
    }
    let value = BigUint::parse_bytes(input.as_bytes(), 10).ok_or(EngineError::InvalidProof)?;
    if &value >= modulus {
        return Err(EngineError::InvalidProof);
    }
    Ok(value)
}

pub(crate) fn scalar_bytes(input: &str) -> Result<[u8; FIELD_BYTES], EngineError> {
    parse_decimal(input, &SCALAR_MODULUS).map(field_bytes)
}

fn field_bytes(value: BigUint) -> [u8; FIELD_BYTES] {
    let bytes = value.to_bytes_be();
    let mut field = [0; FIELD_BYTES];
    field[FIELD_BYTES - bytes.len()..].copy_from_slice(&bytes);
    field
}

fn encode_g1([x, y, z]: [String; 3], negate_y: bool) -> Result<String, EngineError> {
    if z != "1" {
        return Err(EngineError::InvalidProof);
    }
    let x = field_bytes(parse_decimal(&x, &BASE_MODULUS)?);
    let mut y = parse_decimal(&y, &BASE_MODULUS)?;
    if negate_y && y != BigUint::default() {
        y = &*BASE_MODULUS - y;
    }
    Ok(hex::encode([x, field_bytes(y)].concat()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROOF: &[u8] = br#"{"protocol":"groth16","pi_a":["1","2","1"],"pi_b":[["3","4"],["5","6"],["1","0"]],"pi_c":["7","8","1"]}"#;

    fn scalar(n: u8) -> String {
        format!("{n:064x}")
    }

    fn witness_bytes(signals: &[u8]) -> Vec<u8> {
        let mut data = b"wtns".to_vec();
        data.extend(2u32.to_le_bytes());
        data.extend(2u32.to_le_bytes());
        data.extend(1u32.to_le_bytes());
        data.extend(40u64.to_le_bytes());
        data.extend(32u32.to_le_bytes());
        data.extend(SCALAR_MODULUS.to_bytes_le());
        let variables = signals.len() as u32 + 1;
        data.extend(variables.to_le_bytes());
        data.extend(2u32.to_le_bytes());
        data.extend((32 * u64::from(variables)).to_le_bytes());
        for signal in std::iter::once(&1).chain(signals) {
            let mut bytes = [0; FIELD_BYTES];
            bytes[0] = *signal;
            data.extend(bytes);
        }
        data
    }

    #[test]
    fn encodes_solana_proof_and_preserves_public_order() {
        let signals = [scalar(4), scalar(3)];
        let output = encode_proof(PROOF, br#"["4","3"]"#, &signals).unwrap();
        assert_eq!(output.public_inputs, signals);
        assert_eq!(
            output.proof_a,
            format!(
                "{}30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd45",
                scalar(1)
            )
        );
        assert_eq!(
            output.proof_b,
            [scalar(4), scalar(3), scalar(6), scalar(5)].concat()
        );
        assert_eq!(output.proof_c, [scalar(7), scalar(8)].concat());
        assert!(matches!(
            encode_proof(PROOF, br#"["3","4"]"#, &signals),
            Err(EngineError::StatementMismatch)
        ));
    }

    #[test]
    fn rejects_noncanonical_fields_and_wrong_proof_system() {
        assert!(validate_public_inputs(&[scalar(1)]).is_ok());
        assert!(validate_public_inputs(&[SCALAR_MODULUS_HEX.into()]).is_err());
        assert!(validate_public_inputs(&[scalar(12).to_uppercase()]).is_err());
        assert!(matches!(
            encode_proof(PROOF, br#"["01"]"#, &[scalar(1)]),
            Err(EngineError::InvalidProof)
        ));
        let wrong_curve =
            std::str::from_utf8(PROOF)
                .unwrap()
                .replacen('{', "{\"curve\":\"bls12381\",", 1);
        assert!(matches!(
            encode_proof(wrong_curve.as_bytes(), br#"["1"]"#, &[scalar(1)]),
            Err(EngineError::InvalidProof)
        ));
    }

    #[tokio::test]
    async fn checks_public_signals_in_wtns_before_proof_generation() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("witness.wtns");
        let mut data = witness_bytes(&[4, 3]);
        fs::write(&path, &data).await.unwrap();
        assert!(
            check_witness_public_inputs(&path, &[scalar(4), scalar(3)])
                .await
                .is_ok()
        );
        assert!(matches!(
            check_witness_public_inputs(&path, &[scalar(3), scalar(4)]).await,
            Err(EngineError::StatementMismatch)
        ));
        data.pop();
        fs::write(&path, &data).await.unwrap();
        assert!(matches!(
            check_witness_public_inputs(&path, &[scalar(4), scalar(3)]).await,
            Err(EngineError::InvalidWitnessOutput)
        ));
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[tokio::test]
    async fn runs_both_native_process_stages_and_cleans_scratch() {
        use std::os::unix::fs::PermissionsExt;

        let directory = tempfile::tempdir().unwrap();
        let scratch = directory.path().join("scratch");
        let calculator = directory.path().join("calculator");
        let prover = directory.path().join("prover");
        let key = directory.path().join("zkey");
        std::fs::create_dir(&scratch).unwrap();
        std::fs::write(&key, PROOF).unwrap();
        std::fs::write(calculator.with_extension("wtns"), witness_bytes(&[4, 3])).unwrap();
        for (file, script) in [
            (&calculator, "#!/bin/sh\n/bin/cp -- \"$0.wtns\" \"$2\"\n"),
            (
                &prover,
                "#!/bin/sh\n/bin/cp -- \"$1\" \"$3\" && printf '%s' '[\"4\",\"3\"]' > \"$4\"\n",
            ),
        ] {
            std::fs::write(file, script).unwrap();
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let witness = serde_json::json!({"test": "4"});
        let expected = [scalar(4), scalar(3)];
        let proof = prove(
            &calculator,
            &prover,
            &key,
            &witness,
            &expected,
            std::time::Duration::from_secs(5),
            &scratch,
        )
        .await
        .unwrap();
        assert_eq!(proof.public_inputs, expected);
        assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0);
        assert!(matches!(
            prove(
                &calculator,
                &prover,
                &key,
                &witness,
                &[scalar(3), scalar(4)],
                std::time::Duration::from_secs(5),
                &scratch
            )
            .await,
            Err(EngineError::StatementMismatch)
        ));
        assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0);

        std::fs::write(&calculator, "#!/bin/sh\nexec /bin/sleep 30\n").unwrap();
        assert!(matches!(
            prove(
                &calculator,
                &prover,
                &key,
                &witness,
                &expected,
                std::time::Duration::from_millis(250),
                &scratch,
            )
            .await,
            Err(EngineError::Timeout)
        ));
        assert_eq!(std::fs::read_dir(&scratch).unwrap().count(), 0);
    }

    // The supplied proof and WTNS are synthetic. Use an actual pinned Rapidsnark
    // run to produce proof.json and public.json before running this test.
    #[tokio::test]
    #[ignore = "requires a retained synthetic fixture, Rapidsnark output and the Node verifier"]
    async fn serializes_and_reverifies_rapidsnark_fixture() {
        use tokio::io::AsyncWriteExt;

        const CREDIT_FIELDS: &[&str] = &[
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
        const DEBIT_FIELDS: &[&str] = &[
            "oldGlobalRoot",
            "newGlobalRoot",
            "tipRouteRoot",
            "rootSequence",
            "deploymentCommitment",
            "assetId",
            "validAfterSlot",
            "expiresAtSlot",
            "amountCommitment",
            "authorizationCommitment",
            "actionCommitment",
            "nullifier",
            "memoCommitments",
            "successorPortfolioRoots",
            "successorBalanceX",
            "successorBalanceY",
            "encryptedBlindingDeltas",
            "deltaEphemeralPublicX",
            "deltaEphemeralPublicY",
        ];
        const EPOCH_FIELDS: &[&str] = &["seed", "digest", "total", "count", "tokenId"];
        let setting = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
        let (fields, prefix) = match setting("GPRU_TEST_WORKFLOW").as_str() {
            "credit" => (CREDIT_FIELDS, "GPRU"),
            "debit" => (DEBIT_FIELDS, "GPRU_TIN_DEBIT"),
            "epoch" => (EPOCH_FIELDS, "GPRU_EPOCH"),
            _ => panic!("select credit, debit or epoch"),
        };
        let input: Value =
            serde_json::from_slice(&std::fs::read(setting("GPRU_TEST_WITNESS_INPUT")).unwrap())
                .unwrap();
        let public: Vec<String> = fields
            .iter()
            .flat_map(|name| {
                let value = &input[*name];
                value
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(value))
            })
            .map(|value| hex::encode(scalar_bytes(value.as_str().unwrap()).unwrap()))
            .collect();
        check_witness_public_inputs(Path::new(&setting("GPRU_TEST_WTNS")), &public)
            .await
            .unwrap();
        let proof = encode_proof(
            &std::fs::read(setting("GPRU_TEST_RAPIDSNARK_PROOF")).unwrap(),
            &std::fs::read(setting("GPRU_TEST_RAPIDSNARK_PUBLIC")).unwrap(),
            &public,
        )
        .unwrap();

        let verify = |input: SerializedProof| async move {
            let mut command = Command::new(setting("GPRU_TEST_NODE"));
            command
                .arg(setting("GPRU_TEST_VERIFIER"))
                .arg("--verify")
                .env_remove(format!("{prefix}_PROVING_KEY_PATH"))
                .env_remove(format!("{prefix}_CIRCUIT_WASM_PATH"))
                .env_remove(format!("{prefix}_CIRCUIT_BUILD_DIR"))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            let mut process = command.spawn().unwrap();
            process
                .stdin
                .take()
                .unwrap()
                .write_all(&serde_json::to_vec(&input).unwrap())
                .await
                .unwrap();
            tokio::time::timeout(
                std::time::Duration::from_secs(120),
                process.wait_with_output(),
            )
            .await
            .unwrap()
            .unwrap()
        };
        let output = verify(proof.clone()).await;
        assert!(
            output.status.success(),
            "the independent Node proof verifier rejected the fixture"
        );
        let verified: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(
            verified["publicInputs"],
            serde_json::to_value(&public).unwrap()
        );
        assert_eq!(verified["proofA"], proof.proof_a);
        assert_eq!(verified["proofB"], proof.proof_b);
        assert_eq!(verified["proofC"], proof.proof_c);
        let mut altered = proof;
        altered.public_inputs.swap(0, 1);
        assert!(!verify(altered).await.status.success());
    }
}
