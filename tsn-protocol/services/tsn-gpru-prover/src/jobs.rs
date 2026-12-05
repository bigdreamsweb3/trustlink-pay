use crate::authorization::{canonical_digest, valid_id};
use crate::engine::{SerializedProof, validate_public_inputs};
use crate::workflows::Workflow;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const MAX_ATTEMPTS: u8 = 3;
const MAX_JOB_WINDOW_SECONDS: u64 = 900;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProvingJob {
    pub job_id: String,
    pub work_id: String,
    pub work_state_version: u64,
    pub workflow: Workflow,
    pub circuit: String,
    pub attempt: u8,
    pub expires_at: u64,
    pub public_inputs: Vec<String>,
    pub memo_commitments: Vec<String>,
    pub private_input_ref: String,
    pub result_format: ProofFormat,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProofFormat {
    SolanaGroth16,
}

impl ProvingJob {
    pub fn validate(&self, now: u64) -> Result<(), JobError> {
        if !valid_id(&self.job_id)
            || !valid_id(&self.work_id)
            || self.circuit != self.workflow.circuit()
            || !(1..=MAX_ATTEMPTS).contains(&self.attempt)
            || !canonical_digest(&self.private_input_ref)
            || self.public_inputs.len() != self.workflow.public_inputs()
            || validate_public_inputs(&self.public_inputs).is_err()
        {
            return Err(JobError::Invalid);
        }
        let expected_memos = match self.workflow {
            Workflow::Credit => &self.public_inputs[2..3],
            Workflow::Debit => &self.public_inputs[12..14],
            Workflow::Epoch => &self.public_inputs[..0],
            Workflow::Exit => &self.public_inputs[14..15],
        };
        if self.memo_commitments != expected_memos {
            return Err(JobError::Invalid);
        }
        if self.expires_at <= now || self.expires_at.saturating_sub(now) > MAX_JOB_WINDOW_SECONDS {
            return Err(JobError::Deadline);
        }
        Ok(())
    }

    fn same_statement(&self, previous: &Self) -> bool {
        let mut normalized = self.clone();
        normalized.attempt = previous.attempt;
        normalized.expires_at = previous.expires_at;
        &normalized == previous
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRecord {
    pub job: ProvingJob,
    pub requester: String,
    #[serde(flatten)]
    pub outcome: Outcome,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Outcome {
    Running,
    Completed { proof: SerializedProof },
    Failed { code: Failure, retryable: bool },
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Failure {
    InputUnavailable,
    InvalidPrivateInput,
    Expired,
    ExecutionFailed,
    Interrupted,
}

#[derive(Debug, thiserror::Error)]
pub enum JobError {
    #[error("invalid job or public statement")]
    Invalid,
    #[error("job deadline is outside its allowed window")]
    Deadline,
    #[error("job conflicts with an existing attempt")]
    Conflict,
    #[error("job storage unavailable")]
    Store,
}

pub struct JobStore {
    directory: PathBuf,
    _lock: File,
}

impl JobStore {
    pub fn open(directory: PathBuf) -> Result<Self, JobError> {
        create_private_dir(&directory).map_err(|_| JobError::Store)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join("executor.lock"))
            .map_err(|_| JobError::Store)?;
        lock.try_lock().map_err(|_| JobError::Store)?;
        let store = Self {
            directory,
            _lock: lock,
        };
        for entry in fs::read_dir(&store.directory).map_err(|_| JobError::Store)? {
            let path = entry.map_err(|_| JobError::Store)?.path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("json") {
                let mut record = Self::read(&path)?.ok_or(JobError::Store)?;
                if path != store.path(&record.job.job_id) {
                    return Err(JobError::Store);
                }
                if matches!(record.outcome, Outcome::Running) {
                    record.outcome = Outcome::Failed {
                        code: Failure::Interrupted,
                        retryable: true,
                    };
                    store.write(&record)?;
                }
            }
        }
        Ok(store)
    }

    fn path(&self, job_id: &str) -> PathBuf {
        self.directory.join(format!(
            "{}.json",
            hex::encode(Sha256::digest(job_id.as_bytes()))
        ))
    }

    fn read(path: &Path) -> Result<Option<JobRecord>, JobError> {
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| JobError::Store),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(JobError::Store),
        }
    }

    pub fn get(&self, job_id: &str, requester: &str) -> Result<Option<JobRecord>, JobError> {
        Ok(Self::read(&self.path(job_id))?.filter(|record| record.requester == requester))
    }

    pub fn check_admission(
        &self,
        job: &ProvingJob,
        requester: &str,
    ) -> Result<Option<JobRecord>, JobError> {
        let Some(existing) = Self::read(&self.path(&job.job_id))? else {
            return if job.attempt == 1 {
                Ok(None)
            } else {
                Err(JobError::Conflict)
            };
        };
        if existing.requester != requester {
            return Err(JobError::Conflict);
        }
        if existing.job == *job {
            return Ok(Some(existing));
        }
        if existing.job.attempt + 1 == job.attempt
            && job.same_statement(&existing.job)
            && matches!(
                existing.outcome,
                Outcome::Failed {
                    retryable: true,
                    ..
                }
            )
        {
            return Ok(None);
        }
        Err(JobError::Conflict)
    }

    pub fn write(&self, record: &JobRecord) -> Result<(), JobError> {
        let data = serde_json::to_vec(record).map_err(|_| JobError::Store)?;
        let mut file = NamedTempFile::new_in(&self.directory).map_err(|_| JobError::Store)?;
        file.write_all(&data)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| JobError::Store)?;
        file.persist(self.path(&record.job.job_id))
            .map_err(|_| JobError::Store)?;
        #[cfg(unix)]
        File::open(&self.directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| JobError::Store)?;
        Ok(())
    }
}

pub fn create_private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job() -> ProvingJob {
        ProvingJob {
            job_id: "sample-1".into(),
            work_id: "r-1".into(),
            work_state_version: 2,
            workflow: Workflow::Credit,
            circuit: "hidden_head_v1".into(),
            attempt: 1,
            expires_at: 200,
            public_inputs: vec!["00".repeat(32); 13],
            memo_commitments: vec!["00".repeat(32)],
            private_input_ref: "a1".repeat(32),
            result_format: ProofFormat::SolanaGroth16,
        }
    }

    #[test]
    fn binds_count_circuit_and_memo_to_the_job() {
        let mut request = job();
        assert!(request.validate(100).is_ok());
        request.public_inputs[2] = "01".repeat(32);
        assert!(matches!(request.validate(100), Err(JobError::Invalid)));
        request.memo_commitments = vec!["01".repeat(32)];
        assert!(matches!(request.validate(200), Err(JobError::Deadline)));
        request.circuit = "tcap_epoch_v1".into();
        assert!(matches!(request.validate(100), Err(JobError::Invalid)));
    }

    #[test]
    fn interruption_allows_only_a_bounded_retry_of_the_same_statement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("jobs");
        let request = job();
        {
            let store = JobStore::open(path.clone()).unwrap();
            assert!(JobStore::open(path.clone()).is_err());
            assert!(store.check_admission(&request, "node").unwrap().is_none());
            store
                .write(&JobRecord {
                    job: request.clone(),
                    requester: "node".into(),
                    outcome: Outcome::Running,
                })
                .unwrap();
            assert!(store.check_admission(&request, "node").unwrap().is_some());
            assert!(store.get(&request.job_id, "other-node").unwrap().is_none());
        }
        let store = JobStore::open(path).unwrap();
        assert!(matches!(
            store.get(&request.job_id, "node").unwrap().unwrap().outcome,
            Outcome::Failed {
                code: Failure::Interrupted,
                retryable: true
            }
        ));
        let mut retry = request;
        retry.attempt += 1;
        retry.expires_at += 1;
        assert!(store.check_admission(&retry, "node").unwrap().is_none());
        retry.work_state_version += 1;
        assert!(matches!(
            store.check_admission(&retry, "node"),
            Err(JobError::Conflict)
        ));
    }
}
