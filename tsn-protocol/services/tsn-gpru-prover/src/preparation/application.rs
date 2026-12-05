mod credit;
mod crypto;
mod debit;
mod exit;
mod memo;
mod state;

use super::epoch;
use crate::authorization::{canonical_digest, unix_seconds, valid_id};
use crate::jobs::ProvingJob;
use crate::workflows::Workflow;
use crypto_secretbox::{KeyInit, Nonce, Tag, XSalsa20Poly1305, aead::AeadInPlace};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use state::{Candidate, Opening, Snapshots};
use std::fs;
#[cfg(unix)]
use std::fs::File;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use tempfile::NamedTempFile;

const MAX_SEALED_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum PrepError {
    #[error("invalid settlement preparation inputs")]
    Invalid,
    #[error("protected preparation is unavailable")]
    Unavailable,
    #[error("preparation conflicts with the approved job")]
    Conflict,
    #[error("settlement preparation not found")]
    NotFound,
    #[error("settlement preparation expired")]
    Expired,
}

type Result<T> = std::result::Result<T, PrepError>;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Inputs {
    Credit(credit::Inputs),
    Debit(debit::Inputs),
    Epoch(EpochInputs),
    Exit(exit::Inputs),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EpochInputs {
    address: String,
    seed: String,
    digest: String,
    count: usize,
    token_id: u32,
    credits: Vec<CreditObservation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreditObservation {
    sequence: u64,
    epoch: String,
    amount_commitment: String,
    nullifier: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    job_id: String,
    work_id: String,
    work_state_version: u64,
    expires_at: u64,
    inputs: Inputs,
}

impl Request {
    pub fn workflow(&self) -> Workflow {
        match &self.inputs {
            Inputs::Credit(_) => Workflow::Credit,
            Inputs::Debit(_) => Workflow::Debit,
            Inputs::Epoch(_) => Workflow::Epoch,
            Inputs::Exit(_) => Workflow::Exit,
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Prepared {
    pub public_inputs: Vec<String>,
    pub memo_commitments: Vec<String>,
    pub transition: Value,
    pub witness: Value,
    pub candidate: Option<Candidate>,
    pub opening: Option<Opening>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    job_id: String,
    work_id: String,
    work_state_version: u64,
    workflow: Workflow,
    circuit: String,
    expires_at: u64,
    private_input_ref: String,
    public_inputs: Vec<String>,
    memo_commitments: Vec<String>,
    transition: Value,
}

#[derive(Deserialize, Serialize)]
struct Staged {
    requester: String,
    request_sha256: [u8; 32],
    view: View,
    witness: Value,
    candidate: Option<Candidate>,
    opening: Option<Opening>,
}

pub struct Application {
    snapshots: Snapshots,
    directory: PathBuf,
    sealing_key: [u8; 32],
    lock: Mutex<()>,
}

impl Application {
    pub fn open(snapshot_dir: PathBuf, directory: PathBuf, key: &str) -> Result<Self> {
        let snapshots = Snapshots::open(snapshot_dir)?;
        let sealing_key = crypto::raw::<32>(key)?;
        crate::jobs::create_private_dir(&directory).map_err(|_| PrepError::Unavailable)?;
        if !fs::symlink_metadata(&directory).is_ok_and(|item| item.is_dir()) {
            return Err(PrepError::Unavailable);
        }
        Ok(Self {
            snapshots,
            directory,
            sealing_key,
            lock: Mutex::new(()),
        })
    }

    pub fn prepare(&self, request: Request, requester: &str, body_hash: [u8; 32]) -> Result<View> {
        let now = unix_seconds();
        if !valid_id(&request.job_id)
            || !valid_id(&request.work_id)
            || request.expires_at <= now
            || request.expires_at.saturating_sub(now) > 900
        {
            return Err(PrepError::Invalid);
        }
        if let Inputs::Exit(input) = &request.inputs {
            if request.expires_at > input.owner_expires_at()? {
                return Err(PrepError::Invalid);
            }
        }
        let _lock = self.lock.lock().map_err(|_| PrepError::Unavailable)?;
        let path = self.path(&request.job_id);
        if path.exists() {
            let staged = self.read(&request.job_id)?;
            if staged.requester == requester && staged.request_sha256 == body_hash {
                return Ok(staged.view);
            }
            return Err(PrepError::Conflict);
        }
        let workflow = request.workflow();
        let prepared = match request.inputs {
            Inputs::Credit(input) => credit::prepare(input, &self.snapshots, &mut OsRng)?,
            Inputs::Debit(input) => debit::prepare(input, &self.snapshots, &mut OsRng)?,
            Inputs::Epoch(input) => prepare_epoch(input, &self.snapshots)?,
            Inputs::Exit(input) => exit::prepare(input, &self.snapshots, &mut OsRng)?,
        };
        if prepared.public_inputs.len() != workflow.public_inputs()
            || crate::engine::validate_public_inputs(&prepared.public_inputs).is_err()
            || request.expires_at <= unix_seconds()
        {
            return Err(PrepError::Invalid);
        }
        let nonce: [u8; 24] = crypto::bytes(&mut OsRng)?;
        let view = View {
            job_id: request.job_id,
            work_id: request.work_id,
            work_state_version: request.work_state_version,
            workflow,
            circuit: workflow.circuit().to_owned(),
            expires_at: request.expires_at,
            private_input_ref: hex::encode(crypto::sha(&[
                b"TSN_GPRU_PREPARATION_V1\0",
                &body_hash,
                &nonce,
            ])),
            public_inputs: prepared.public_inputs,
            memo_commitments: prepared.memo_commitments,
            transition: prepared.transition,
        };
        let staged = Staged {
            requester: requester.to_owned(),
            request_sha256: body_hash,
            view: view.clone(),
            witness: prepared.witness,
            candidate: prepared.candidate,
            opening: prepared.opening,
        };
        self.write(&staged, nonce)?;
        Ok(view)
    }

    pub fn witness(&self, job: &ProvingJob, requester: &str) -> Result<Value> {
        self.approved_stage(job, requester)
            .map(|stage| stage.witness)
    }

    pub fn view(&self, job_id: &str, requester: &str) -> Result<View> {
        if !self
            .path(job_id)
            .try_exists()
            .map_err(|_| PrepError::Unavailable)?
        {
            return Err(PrepError::NotFound);
        }
        let staged = self.read(job_id)?;
        if staged.requester != requester {
            return Err(PrepError::NotFound);
        }
        if staged.view.expires_at <= unix_seconds() {
            return Err(PrepError::Expired);
        }
        Ok(staged.view)
    }

    pub fn publish(&self, job: &ProvingJob, requester: &str) -> Result<()> {
        let staged = self.approved_stage(job, requester)?;
        self.snapshots
            .publish(staged.candidate.as_ref(), staged.opening.as_ref())
    }

    fn approved_stage(&self, job: &ProvingJob, requester: &str) -> Result<Staged> {
        let staged = self.read(&job.job_id)?;
        let view = &staged.view;
        if staged.requester != requester
            || view.work_id != job.work_id
            || view.work_state_version != job.work_state_version
            || view.workflow != job.workflow
            || view.circuit != job.circuit
            || view.private_input_ref != job.private_input_ref
            || view.public_inputs != job.public_inputs
            || view.memo_commitments != job.memo_commitments
            || view.expires_at < job.expires_at
        {
            return Err(PrepError::Conflict);
        }
        if view.expires_at <= unix_seconds() {
            return Err(PrepError::Expired);
        }
        Ok(staged)
    }

    fn path(&self, job_id: &str) -> PathBuf {
        let id = crypto::sha(&[job_id.as_bytes()]);
        self.directory.join(format!("{}.sealed", hex::encode(id)))
    }

    fn read(&self, job_id: &str) -> Result<Staged> {
        let mut bytes = state::read_bytes(&self.path(job_id), MAX_SEALED_BYTES)?;
        if bytes.len() < 40 {
            return Err(PrepError::Invalid);
        }
        let (nonce, rest) = bytes.split_at_mut(24);
        let (tag, ciphertext) = rest.split_at_mut(16);
        XSalsa20Poly1305::new((&self.sealing_key).into())
            .decrypt_in_place_detached(
                Nonce::from_slice(nonce),
                b"",
                ciphertext,
                Tag::from_slice(tag),
            )
            .map_err(|_| PrepError::Invalid)?;
        let stage: Staged = serde_json::from_slice(ciphertext).map_err(|_| PrepError::Invalid)?;
        if stage.view.job_id != job_id || !canonical_digest(&stage.view.private_input_ref) {
            return Err(PrepError::Conflict);
        }
        Ok(stage)
    }

    fn write(&self, stage: &Staged, nonce: [u8; 24]) -> Result<()> {
        let mut plaintext = serde_json::to_vec(stage).map_err(|_| PrepError::Invalid)?;
        if plaintext.len() as u64 + 40 > MAX_SEALED_BYTES {
            return Err(PrepError::Invalid);
        }
        let tag = XSalsa20Poly1305::new((&self.sealing_key).into())
            .encrypt_in_place_detached((&nonce).into(), b"", &mut plaintext)
            .map_err(|_| PrepError::Invalid)?;
        let mut file =
            NamedTempFile::new_in(&self.directory).map_err(|_| PrepError::Unavailable)?;
        file.write_all(&nonce)
            .and_then(|_| file.write_all(&tag))
            .and_then(|_| file.write_all(&plaintext))
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| PrepError::Unavailable)?;
        file.persist_noclobber(self.path(&stage.view.job_id))
            .map_err(|error| {
                if error.error.kind() == io::ErrorKind::AlreadyExists {
                    PrepError::Conflict
                } else {
                    PrepError::Unavailable
                }
            })?;
        #[cfg(unix)]
        File::open(&self.directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| PrepError::Unavailable)?;
        Ok(())
    }
}

fn prepare_epoch(input: EpochInputs, snapshots: &Snapshots) -> Result<Prepared> {
    let address_bytes = crypto::pubkey(&input.address)?;
    let seed = crypto::reduce(&crypto::sha(&[
        b"TSN_TCAP_CREDIT_EPOCH_V1\0",
        &address_bytes,
    ]));
    if crypto::hex_field(&input.seed)? != seed
        || !(2..=64).contains(&input.count)
        || input.credits.len() != input.count
    {
        return Err(PrepError::Invalid);
    }
    let credits = input
        .credits
        .into_iter()
        .map(|credit| {
            let opening = snapshots.opening(&credit.amount_commitment)?;
            Ok(epoch::Credit {
                sequence: credit.sequence,
                epoch: credit.epoch,
                amount_commitment: credit.amount_commitment,
                nullifier: credit.nullifier,
                opening: epoch::Opening {
                    version: opening.version,
                    token_id: opening.token_id,
                    amount: opening.amount,
                    blinding: opening.blinding,
                    nullifier: opening.nullifier,
                },
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let address = input.address;
    let capture = epoch::Capture {
        address: address.clone(),
        seed: input.seed,
        digest: input.digest,
        count: input.count,
        token_id: input.token_id,
        credits,
    };
    let (witness, public) = epoch::derive(capture).ok_or(PrepError::Invalid)?;
    let transition = json!({ "accountingEpoch": address, "total": witness["total"] });
    Ok(Prepared {
        public_inputs: public.into(),
        memo_commitments: Vec::new(),
        transition,
        witness,
        candidate: None,
        opening: None,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::jobs::ProofFormat;
    use state::OpeningRecord;

    pub(crate) fn epoch_request(directory: &std::path::Path, expires_at: u64) -> Value {
        let snapshots = Snapshots::open(directory.to_path_buf()).unwrap();
        let mut hashes = crypto::Hashes::new().unwrap();
        let address_bytes = [4u8; 32];
        let address = bs58::encode(address_bytes).into_string();
        let seed = crypto::reduce(&crypto::sha(&[
            b"TSN_TCAP_CREDIT_EPOCH_V1\0",
            &address_bytes,
        ]));
        let mut digest = seed;
        let credits: Vec<_> = [(1u64, 100u64, 21u64, 31u64), (2, 400, 22, 32)]
            .into_iter()
            .map(|(sequence, amount, blinding, nullifier)| {
                let commitment = hashes
                    .hash(&[
                        crypto::constant("1880519585059740412114005250091737410720192050"),
                        7u64.into(),
                        amount.into(),
                        blinding.into(),
                        nullifier.into(),
                    ])
                    .unwrap();
                let opening = Opening {
                    commitment: crypto::scalar_hex(commitment),
                    record: OpeningRecord {
                        version: 2,
                        token_id: 7,
                        amount: amount.to_string(),
                        blinding: blinding.to_string(),
                        nullifier: crypto::scalar_hex(nullifier.into()),
                    },
                };
                digest = hashes
                    .hash(&[digest, commitment, nullifier.into()])
                    .unwrap();
                snapshots.publish(None, Some(&opening)).unwrap();
                json!({
                    "sequence": sequence, "epoch": address,
                    "amountCommitment": opening.commitment, "nullifier": opening.record.nullifier,
                })
            })
            .collect();
        json!({"jobId":"epoch-1","workId":"work-1","workStateVersion":2,"expiresAt":expires_at,
            "inputs":{"epoch":{
                "address": address, "seed": crypto::scalar_hex(seed), "count": 2, "tokenId": 7, "credits": credits,
                "digest": crypto::scalar_hex(digest),
            }}
        })
    }

    #[test]
    fn resolves_protected_openings_and_recovers_the_exact_approved_epoch_job() {
        let directory = tempfile::tempdir().unwrap();
        let prepared = directory.path().join("prepared");
        let deadline = unix_seconds() + 120;
        let body = epoch_request(directory.path(), deadline);
        let hash = crypto::sha(&[&serde_json::to_vec(&body).unwrap()]);
        let key = "44".repeat(32);
        let open =
            || Application::open(directory.path().to_path_buf(), prepared.clone(), &key).unwrap();
        let app = open();
        let view = app
            .prepare(serde_json::from_value(body.clone()).unwrap(), "node", hash)
            .unwrap();
        assert_eq!(view.transition["total"], "500");
        let public = serde_json::to_value(&view).unwrap();
        for name in [
            "opening",
            "witness",
            "candidate",
            "blindings",
            "amounts",
            "nullifiers",
        ] {
            assert!(public.get(name).is_none());
        }
        assert!(matches!(
            app.prepare(
                serde_json::from_value(body.clone()).unwrap(),
                "node",
                [1; 32]
            ),
            Err(PrepError::Conflict)
        ));
        drop(app);
        let reopened = open();
        let replay = reopened
            .prepare(serde_json::from_value(body).unwrap(), "node", hash)
            .unwrap();
        assert_eq!(replay.private_input_ref, view.private_input_ref);
        let mut job = ProvingJob {
            job_id: "epoch-1".into(),
            work_id: "work-1".into(),
            work_state_version: 2,
            workflow: Workflow::Epoch,
            circuit: Workflow::Epoch.circuit().to_owned(),
            attempt: 1,
            expires_at: deadline,
            public_inputs: view.public_inputs,
            memo_commitments: Vec::new(),
            private_input_ref: view.private_input_ref,
            result_format: ProofFormat::SolanaGroth16,
        };
        let witness = reopened.witness(&job, "node").unwrap();
        assert_eq!(witness["amounts"][0], "100");
        assert_eq!(witness["amounts"][1], "400");
        assert_eq!(witness["amounts"][63], "0");
        assert!(reopened.witness(&job, "different-node").is_err());
        job.public_inputs.swap(0, 1);
        assert!(matches!(
            reopened.witness(&job, "node"),
            Err(PrepError::Conflict)
        ));
        let mut sealed = fs::read(reopened.path("epoch-1")).unwrap();
        assert!(
            !sealed
                .windows(b"blindings".len())
                .any(|window| window == b"blindings")
        );
        sealed[40] ^= 1;
        fs::write(reopened.path("epoch-1"), sealed).unwrap();
        assert!(matches!(
            reopened.witness(&job, "node"),
            Err(PrepError::Invalid)
        ));
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[tokio::test]
    #[ignore = "requires the retained development artifacts and Node.js"]
    async fn proves_prepared_epoch_openings_with_retained_artifacts() {
        let directory = tempfile::tempdir().unwrap();
        let input = epoch_request(directory.path(), unix_seconds() + 500);
        let snapshots = Snapshots::open(directory.path().to_path_buf()).unwrap();
        let Request {
            inputs: Inputs::Epoch(epoch),
            ..
        } = serde_json::from_value(input).unwrap()
        else {
            panic!("expected epoch preparation input");
        };
        let result = prepare_epoch(epoch, &snapshots).unwrap();
        verify_with_retained_artifacts(Workflow::Epoch, &result).await;
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[tokio::test]
    #[ignore = "requires a separately pinned exit development key set and Node.js"]
    async fn proves_prepared_exit_with_matching_development_keys() {
        let prepared = exit::tests::prepared_fixture(30);
        verify_with_retained_artifacts(Workflow::Exit, &prepared).await;
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    pub(super) async fn verify_with_retained_artifacts(workflow: Workflow, prepared: &Prepared) {
        use crate::{engine, workflows::Registry};
        use std::os::unix::fs::PermissionsExt;
        use std::path::Path;
        use std::process::Stdio;
        use std::time::Duration;
        use tokio::io::AsyncWriteExt;
        use tokio::process::Command;

        let service = Path::new(env!("CARGO_MANIFEST_DIR"));
        let base = service.join("config");
        let retained = base.join("retained-development.json");
        let mut config: Value = serde_json::from_slice(&fs::read(&retained).unwrap()).unwrap();
        let (name, prefix, verifier_path) = match workflow {
            Workflow::Credit => ("credit", "GPRU", "scripts/node-prove.mjs"),
            Workflow::Debit => ("debit", "GPRU_TIN_DEBIT", "tools/node-prove.mjs"),
            Workflow::Epoch => ("epoch", "GPRU_EPOCH", "scripts/node-prove.mjs"),
            Workflow::Exit => ("exit", "GPRU_TIN_EXIT", "tools/node-prove.mjs"),
        };
        let circuit = service.join("../../programs/gpru/circuits");
        let scratch = tempfile::tempdir().unwrap();
        let registry_path = if workflow == Workflow::Exit {
            let metadata = fs::canonicalize(
                std::env::var_os("GPRU_TEST_EXIT_METADATA_PATH")
                    .expect("set GPRU_TEST_EXIT_METADATA_PATH"),
            )
            .unwrap();
            let pin = std::env::var("GPRU_TEST_EXIT_METADATA_SHA256")
                .expect("set GPRU_TEST_EXIT_METADATA_SHA256");
            let folder = metadata.parent().unwrap();
            let mut entry = config["workflows"][name].clone();
            entry["keys"] = json!({
                "metadata": metadata, "metadataSha256": pin,
                "provingKey": folder.join("tin_exit_dev_only.zkey"),
                "verificationKey": folder.join("verification_key.json"),
            });
            config["workflows"] = json!({"exit": entry});
            config["nativeWitnessDir"] =
                json!(base.join(config["nativeWitnessDir"].as_str().unwrap()));
            config["rapidsnark"]["executable"] =
                json!(base.join(config["rapidsnark"]["executable"].as_str().unwrap()));
            let file = scratch.path().join("exit-registry.json");
            fs::write(&file, serde_json::to_vec(&config).unwrap()).unwrap();
            file
        } else {
            retained
        };
        let registry = Registry::load(&registry_path).unwrap();
        let artifacts = registry.get(workflow).unwrap();
        let keys = &config["workflows"][name]["keys"];
        let metadata = base.join(keys["metadata"].as_str().unwrap());
        let wasm = if workflow == Workflow::Exit {
            circuit
                .join(workflow.circuit())
                .join("build/native-tin-exit/main_js/main.wasm")
        } else {
            metadata
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join("main_js/main.wasm")
        };
        let cli = circuit.join("hidden_head_v1/node_modules/snarkjs/build/cli.cjs");
        let verifier = circuit.join(workflow.circuit()).join(verifier_path);
        let node = std::env::var("GPRU_TEST_NODE").unwrap_or_else(|_| "/usr/bin/node".into());
        let calculator = scratch.path().join("wasm-calculator");
        let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
        // Exercise the real circuit on test CPUs that lack the native calculator's ADX/BMI2.
        fs::write(
            &calculator,
            format!(
                "#!/bin/sh\nexec {} {} wtns calculate {} \"$1\" \"$2\"\n",
                quote(&node),
                quote(cli.to_str().unwrap()),
                quote(wasm.to_str().unwrap())
            ),
        )
        .unwrap();
        fs::set_permissions(&calculator, fs::Permissions::from_mode(0o700)).unwrap();
        let proof = engine::prove(
            &calculator,
            &artifacts.rapidsnark,
            &artifacts.zkey,
            &prepared.witness,
            &prepared.public_inputs,
            Duration::from_secs(300),
            scratch.path(),
        )
        .await
        .unwrap();
        assert_eq!(proof.public_inputs, prepared.public_inputs);

        let verify = |proof: engine::SerializedProof| {
            let mut command = Command::new(&node);
            command
                .arg(&verifier)
                .arg("--verify")
                .env_clear()
                .env(
                    format!("{prefix}_VERIFICATION_KEY_PATH"),
                    &artifacts.verification_key,
                )
                .env(format!("{prefix}_PROVER_METADATA_PATH"), &metadata)
                .env(
                    format!("{prefix}_PROVER_METADATA_SHA256"),
                    keys["metadataSha256"].as_str().unwrap(),
                )
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            async move {
                let mut child = command.spawn().unwrap();
                child
                    .stdin
                    .take()
                    .unwrap()
                    .write_all(&serde_json::to_vec(&proof).unwrap())
                    .await
                    .unwrap();
                tokio::time::timeout(Duration::from_secs(120), child.wait_with_output())
                    .await
                    .unwrap()
                    .unwrap()
            }
        };
        let accepted = verify(proof.clone()).await;
        assert!(
            accepted.status.success(),
            "Node verifier rejected the prepared {name} proof"
        );
        let verified: Value = serde_json::from_slice(&accepted.stdout).unwrap();
        assert_eq!(verified["publicInputs"], json!(prepared.public_inputs));
        let mut substituted = proof;
        substituted.public_inputs.swap(0, 1);
        assert!(!verify(substituted.clone()).await.status.success());
        if workflow == Workflow::Exit {
            substituted.public_inputs.swap(0, 1);
            for index in [8, 9] {
                let mut changed = substituted.clone();
                changed.public_inputs[index] = "00".repeat(32);
                assert!(!verify(changed).await.status.success());
            }
        }
    }
}
