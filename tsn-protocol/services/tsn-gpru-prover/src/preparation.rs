use crate::authorization::canonical_digest;
use crate::jobs::{Failure, ProvingJob};
use crate::workflows::Workflow;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tokio::io::AsyncReadExt;

pub mod application;
mod epoch;

const MAX_PRIVATE_BYTES: usize = 512 * 1024;

/// Offline integration input. Application preparation must supply its own
/// service-owned adapter before a workflow is exposed for settlement.
pub struct PreparedFixtures {
    directory: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fixture {
    job_id: String,
    workflow: Workflow,
    circuit: String,
    witness: Option<Value>,
    epoch: Option<epoch::Capture>,
}

impl PreparedFixtures {
    pub fn open(directory: PathBuf) -> std::io::Result<Self> {
        let metadata = std::fs::symlink_metadata(&directory)?;
        if !metadata.is_dir() {
            return Err(std::io::Error::other("fixture path is not a directory"));
        }
        Ok(Self { directory })
    }

    pub async fn resolve(&self, job: &ProvingJob) -> Result<Value, Failure> {
        if !canonical_digest(&job.private_input_ref) {
            return Err(Failure::InvalidPrivateInput);
        }
        let path = self
            .directory
            .join(format!("{}.json", job.private_input_ref));
        let mut options = tokio::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        let file = options
            .open(path)
            .await
            .map_err(|_| Failure::InputUnavailable)?;
        if !file
            .metadata()
            .await
            .map_err(|_| Failure::InputUnavailable)?
            .is_file()
        {
            return Err(Failure::InvalidPrivateInput);
        }
        let mut bytes = Vec::new();
        file.take(MAX_PRIVATE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| Failure::InputUnavailable)?;
        if bytes.len() > MAX_PRIVATE_BYTES
            || hex::encode(Sha256::digest(&bytes)) != job.private_input_ref
        {
            return Err(Failure::InvalidPrivateInput);
        }
        let fixture: Fixture =
            serde_json::from_slice(&bytes).map_err(|_| Failure::InvalidPrivateInput)?;
        if fixture.job_id != job.job_id
            || fixture.workflow != job.workflow
            || fixture.circuit != job.circuit
        {
            return Err(Failure::InvalidPrivateInput);
        }
        match (fixture.witness, fixture.epoch) {
            (None, Some(capture)) if job.workflow == Workflow::Epoch => {
                epoch::prepare(capture, &job.public_inputs).ok_or(Failure::InvalidPrivateInput)
            }
            (Some(value), None) if value.is_object() => Ok(value),
            _ => Err(Failure::InvalidPrivateInput),
        }
    }
}
