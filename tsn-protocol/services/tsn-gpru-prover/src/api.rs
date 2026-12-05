use crate::authorization::{Authorizer, unix_seconds, valid_id};
use crate::engine;
use crate::jobs::{Failure, JobError, JobRecord, JobStore, Outcome, ProvingJob};
use crate::preparation::PreparedFixtures;
use crate::workflows::{Registry, Workflow};
use axum::body::to_bytes;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, Semaphore};

const MAX_REQUEST_BYTES: usize = 16 * 1024;

pub struct Service {
    authorizer: Authorizer,
    registry: Registry,
    jobs: Mutex<JobStore>,
    slots: Arc<Semaphore>,
    fixtures: Option<PreparedFixtures>,
    scratch_dir: PathBuf,
}

impl Service {
    pub fn new(
        authorizer: Authorizer,
        registry: Registry,
        jobs: JobStore,
        fixtures: Option<PreparedFixtures>,
        scratch_dir: PathBuf,
        max_active_jobs: usize,
    ) -> Self {
        Self {
            authorizer,
            registry,
            jobs: Mutex::new(jobs),
            fixtures,
            scratch_dir,
            slots: Arc::new(Semaphore::new(max_active_jobs)),
        }
    }

    fn unavailable(&self, workflow: Workflow) -> Option<&'static str> {
        if workflow == Workflow::Exit {
            return Some("EXIT_PROVING_ARTIFACTS_UNAVAILABLE");
        }
        if self.registry.get(workflow).is_none() {
            return Some("PROVING_ARTIFACTS_UNAVAILABLE");
        }
        if self.fixtures.is_none() {
            return Some("APPLICATION_PREPARATION_UNAVAILABLE");
        }
        if !compatible_host() {
            return Some("NATIVE_CPU_UNSUPPORTED");
        }
        None
    }

    async fn execute(&self, job: &ProvingJob) -> Outcome {
        let Some(artifacts) = self.registry.get(job.workflow) else {
            return Outcome::Failed {
                code: Failure::ExecutionFailed,
                retryable: false,
            };
        };
        let Some(fixtures) = &self.fixtures else {
            return Outcome::Failed {
                code: Failure::InvalidPrivateInput,
                retryable: false,
            };
        };
        let deadline = job.expires_at.saturating_sub(unix_seconds());
        if deadline == 0 {
            return Outcome::Failed {
                code: Failure::Expired,
                retryable: true,
            };
        }
        let running = async {
            let witness = fixtures.resolve(job).await?;
            engine::prove(
                &artifacts.calculator,
                &artifacts.rapidsnark,
                &artifacts.zkey,
                &witness,
                &job.public_inputs,
                Duration::from_secs(deadline),
                &self.scratch_dir,
            )
            .await
            .map_err(|error| match error {
                engine::EngineError::Timeout => Failure::Expired,
                engine::EngineError::FilesUnavailable => Failure::InputUnavailable,
                _ => Failure::ExecutionFailed,
            })
        };
        match tokio::time::timeout(Duration::from_secs(deadline), running).await {
            Ok(Ok(proof)) if job.expires_at > unix_seconds() => Outcome::Completed { proof },
            Ok(Err(code)) => Outcome::Failed {
                code,
                retryable: matches!(code, Failure::InputUnavailable | Failure::Expired),
            },
            _ => Outcome::Failed {
                code: Failure::Expired,
                retryable: true,
            },
        }
    }
}

fn compatible_host() -> bool {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        std::is_x86_feature_detected!("bmi2") && std::is_x86_feature_detected!("adx")
    }
    #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
    {
        false
    }
}

pub fn router(service: Service) -> Router {
    Router::new()
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .route("/v1/capabilities", get(capabilities))
        .route("/v1/jobs", post(submit))
        .route("/v1/jobs/{job_id}", get(result))
        .layer(axum::middleware::map_response(no_store))
        .with_state(Arc::new(service))
}

async fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Capability {
    workflow: Workflow,
    circuit: &'static str,
    public_inputs: usize,
    native_calculator: bool,
    prepared_fixture_proving: bool,
    settlement_proving: bool,
    unavailable_reason: Option<&'static str>,
}

async fn capabilities(State(service): State<Arc<Service>>) -> Json<Vec<Capability>> {
    Json(
        Workflow::ALL
            .into_iter()
            .map(|workflow| {
                let unavailable_reason = service.unavailable(workflow);
                Capability {
                    workflow,
                    circuit: workflow.circuit(),
                    public_inputs: workflow.public_inputs(),
                    native_calculator: service.registry.witness_calculator(workflow).is_some(),
                    prepared_fixture_proving: unavailable_reason.is_none(),
                    settlement_proving: false,
                    unavailable_reason,
                }
            })
            .collect(),
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobView {
    job_id: String,
    workflow: Workflow,
    circuit: String,
    work_id: String,
    work_state_version: u64,
    attempt: u8,
    expires_at: u64,
    #[serde(flatten)]
    outcome: Outcome,
}

impl From<JobRecord> for JobView {
    fn from(record: JobRecord) -> Self {
        Self {
            job_id: record.job.job_id,
            workflow: record.job.workflow,
            circuit: record.job.circuit,
            work_id: record.job.work_id,
            work_state_version: record.job.work_state_version,
            attempt: record.job.attempt,
            expires_at: record.job.expires_at,
            outcome: record.outcome,
        }
    }
}

struct Error(StatusCode, &'static str);

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({"error": self.1}))).into_response()
    }
}

impl From<JobError> for Error {
    fn from(error: JobError) -> Self {
        match error {
            JobError::Invalid => Self(StatusCode::BAD_REQUEST, "INVALID_PROVING_JOB"),
            JobError::Deadline => Self(StatusCode::BAD_REQUEST, "INVALID_PROVING_JOB_DEADLINE"),
            JobError::Conflict => Self(StatusCode::CONFLICT, "PROVING_JOB_CONFLICT"),
            JobError::Store => Self(
                StatusCode::SERVICE_UNAVAILABLE,
                "PROVING_JOB_STORE_UNAVAILABLE",
            ),
        }
    }
}

async fn submit(State(service): State<Arc<Service>>, request: Request) -> Result<Response, Error> {
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, MAX_REQUEST_BYTES)
        .await
        .map_err(|_| Error(StatusCode::PAYLOAD_TOO_LARGE, "PROVING_REQUEST_TOO_LARGE"))?;
    let now = unix_seconds();
    let requester = service
        .authorizer
        .authenticate(&parts.method, &parts.uri, &parts.headers, &bytes, now)
        .ok_or(Error(
            StatusCode::UNAUTHORIZED,
            "PROVING_REQUEST_UNAUTHORIZED",
        ))?
        .to_owned();
    let job: ProvingJob = serde_json::from_slice(&bytes)
        .map_err(|_| Error(StatusCode::BAD_REQUEST, "INVALID_PROVING_JOB"))?;
    let store = service.jobs.lock().await;
    if let Some(record) = store.check_admission(&job, &requester)? {
        return Ok(Json(JobView::from(record)).into_response());
    }
    job.validate(now)?;
    if let Some(reason) = service.unavailable(job.workflow) {
        return Err(Error(StatusCode::SERVICE_UNAVAILABLE, reason));
    }
    let slot = service
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "PROVER_CAPACITY_EXCEEDED"))?;
    let accepted = JobRecord {
        job: job.clone(),
        requester: requester.clone(),
        outcome: Outcome::Running,
    };
    store.write(&accepted)?;
    drop(store);
    tokio::spawn(async move {
        let outcome = service.execute(&job).await;
        if service
            .jobs
            .lock()
            .await
            .write(&JobRecord {
                job,
                requester,
                outcome,
            })
            .is_err()
        {
            eprintln!("PROVING_JOB_RESULT_WRITE_FAILED");
        }
        drop(slot);
    });
    Ok((StatusCode::ACCEPTED, Json(JobView::from(accepted))).into_response())
}

async fn result(
    State(service): State<Arc<Service>>,
    Path(job_id): Path<String>,
    request: Request,
) -> Result<Json<JobView>, Error> {
    let requester = service
        .authorizer
        .authenticate(
            request.method(),
            request.uri(),
            request.headers(),
            b"",
            unix_seconds(),
        )
        .ok_or(Error(
            StatusCode::UNAUTHORIZED,
            "PROVING_REQUEST_UNAUTHORIZED",
        ))?;
    if !valid_id(&job_id) {
        return Err(Error(StatusCode::BAD_REQUEST, "INVALID_PROVING_JOB"));
    }
    let record = service
        .jobs
        .lock()
        .await
        .get(&job_id, requester)?
        .ok_or(Error(StatusCode::NOT_FOUND, "PROVING_JOB_NOT_FOUND"))?;
    Ok(Json(JobView::from(record)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::ProofFormat;
    use axum::body::Body;
    use axum::http::Request;
    use hmac::{Hmac, Mac};
    use sha2::{Digest, Sha256};
    use tower::ServiceExt;

    fn signed_request(body: Vec<u8>) -> Request<Body> {
        let auth_expires = (unix_seconds() + 60).to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(&[0x17; 32]).unwrap();
        mac.update(
            format!("TSN_GPRU_JOB_AUTH_V1\nPOST\n/v1/jobs\nnode\n{auth_expires}\n").as_bytes(),
        );
        mac.update(&Sha256::digest(&body));
        Request::post("/v1/jobs")
            .header("x-gpru-requester", "node")
            .header("x-gpru-auth-expires", auth_expires)
            .header("x-gpru-signature", hex::encode(mac.finalize().into_bytes()))
            .body(Body::from(body))
            .unwrap()
    }

    #[tokio::test]
    async fn authenticated_exit_fails_closed_without_creating_a_job() {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("manifest.json");
        std::fs::write(&config, br#"{"nativeWitnessDir":"unused","workflows":{}}"#).unwrap();
        let jobs_dir = root.path().join("jobs");
        let app = router(Service::new(
            Authorizer::new("node".into(), &"17".repeat(32)).unwrap(),
            Registry::load(&config).unwrap(),
            JobStore::open(jobs_dir.clone()).unwrap(),
            None,
            root.path().to_path_buf(),
            1,
        ));
        let body = serde_json::to_vec(&ProvingJob {
            job_id: "exit-test".into(),
            work_id: "receiver-exit-test".into(),
            work_state_version: 1,
            workflow: Workflow::Exit,
            circuit: Workflow::Exit.circuit().into(),
            attempt: 1,
            expires_at: unix_seconds() + 150,
            public_inputs: vec!["00".repeat(32); 21],
            memo_commitments: vec!["00".repeat(32)],
            private_input_ref: "ab".repeat(32),
            result_format: ProofFormat::SolanaGroth16,
        })
        .unwrap();
        let unauthorized = app
            .clone()
            .oneshot(
                Request::post("/v1/jobs")
                    .body(Body::from(body.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        let rejected = app.oneshot(signed_request(body)).await.unwrap();
        assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(rejected.headers()[header::CACHE_CONTROL], "no-store");
        let json: serde_json::Value =
            serde_json::from_slice(&to_bytes(rejected.into_body(), 512).await.unwrap()).unwrap();
        assert_eq!(json["error"], "EXIT_PROVING_ARTIFACTS_UNAVAILABLE");
        assert_eq!(std::fs::read_dir(jobs_dir).unwrap().count(), 1);
    }
}
