use crate::authorization::{Authorizer, unix_seconds, valid_id};
use crate::engine;
use crate::jobs::{Failure, JobError, JobRecord, JobStore, Outcome, ProvingJob};
use crate::preparation::PreparedFixtures;
use crate::preparation::application::{Application, PrepError};
use crate::workflows::{Registry, Workflow};
use axum::body::to_bytes;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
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
    read_slots: Arc<Semaphore>,
    fixtures: Option<PreparedFixtures>,
    application: Option<Arc<Application>>,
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
            application: None,
            scratch_dir,
            slots: Arc::new(Semaphore::new(max_active_jobs)),
            read_slots: Arc::new(Semaphore::new(max_active_jobs)),
        }
    }

    pub fn with_application(mut self, application: Option<Application>) -> Self {
        self.application = application.map(Arc::new);
        self
    }

    fn unavailable(&self, workflow: Workflow) -> Option<&'static str> {
        if self.registry.get(workflow).is_none() {
            return Some(match workflow {
                Workflow::Exit => "EXIT_PROVING_ARTIFACTS_UNAVAILABLE",
                _ => "PROVING_ARTIFACTS_UNAVAILABLE",
            });
        }
        if self.application.is_none() && (self.fixtures.is_none() || workflow == Workflow::Exit) {
            return Some("APPLICATION_PREPARATION_UNAVAILABLE");
        }
        if !compatible_host() {
            return Some("NATIVE_CPU_UNSUPPORTED");
        }
        None
    }

    async fn execute(
        &self,
        job: &ProvingJob,
        prepared_witness: Option<serde_json::Value>,
    ) -> Outcome {
        let Some(artifacts) = self.registry.get(job.workflow) else {
            return Outcome::Failed {
                code: Failure::ExecutionFailed,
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
            let witness = if let Some(witness) = prepared_witness {
                witness
            } else if let Some(fixtures) = &self.fixtures {
                fixtures.resolve(job).await?
            } else {
                return Err(Failure::InvalidPrivateInput);
            };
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
        .route("/v1/preparations", post(prepare))
        .route("/v1/preparations/{job_id}", get(preparation))
        .route("/v1/preparations/{job_id}/publish", post(publish))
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
    application_preparation: bool,
    application_proving: bool,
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
                    prepared_fixture_proving: service.application.is_none()
                        && service.fixtures.is_some()
                        && unavailable_reason.is_none(),
                    application_preparation: service.application.is_some(),
                    application_proving: service.application.is_some()
                        && unavailable_reason.is_none(),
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
    private_input_ref: String,
    statement_public_inputs: Vec<String>,
    memo_commitments: Vec<String>,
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
            private_input_ref: record.job.private_input_ref,
            statement_public_inputs: record.job.public_inputs,
            memo_commitments: record.job.memo_commitments,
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

impl From<PrepError> for Error {
    fn from(error: PrepError) -> Self {
        match error {
            PrepError::Invalid => Self(StatusCode::BAD_REQUEST, "INVALID_SETTLEMENT_PREPARATION"),
            PrepError::Unavailable => Self(
                StatusCode::SERVICE_UNAVAILABLE,
                "SETTLEMENT_PREPARATION_UNAVAILABLE",
            ),
            PrepError::Conflict => Self(StatusCode::CONFLICT, "SETTLEMENT_PREPARATION_CONFLICT"),
            PrepError::NotFound => Self(StatusCode::NOT_FOUND, "SETTLEMENT_PREPARATION_NOT_FOUND"),
            PrepError::Expired => Self(StatusCode::CONFLICT, "SETTLEMENT_PREPARATION_EXPIRED"),
        }
    }
}

async fn prepare(State(service): State<Arc<Service>>, request: Request) -> Result<Response, Error> {
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, 64 * 1024)
        .await
        .map_err(|_| Error(StatusCode::PAYLOAD_TOO_LARGE, "PROVING_REQUEST_TOO_LARGE"))?;
    let requester = service
        .authorizer
        .authenticate(
            &parts.method,
            &parts.uri,
            &parts.headers,
            &bytes,
            unix_seconds(),
        )
        .ok_or(Error(
            StatusCode::UNAUTHORIZED,
            "PROVING_REQUEST_UNAUTHORIZED",
        ))?
        .to_owned();
    let application = service.application.as_ref().cloned().ok_or(Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "APPLICATION_PREPARATION_UNAVAILABLE",
    ))?;
    let input = serde_json::from_slice(&bytes).map_err(|_| PrepError::Invalid)?;
    let hash: [u8; 32] = Sha256::digest(&bytes).into();
    drop(bytes);
    let slot = service
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "PROVER_CAPACITY_EXCEEDED"))?;
    let view = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        application.prepare(input, &requester, hash)
    })
    .await
    .map_err(|_| PrepError::Unavailable)??;
    Ok(Json(view).into_response())
}

async fn preparation(
    State(service): State<Arc<Service>>,
    Path(job_id): Path<String>,
    request: Request,
) -> Result<impl IntoResponse, Error> {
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
        ))?
        .to_owned();
    if !valid_id(&job_id) {
        return Err(PrepError::Invalid.into());
    }
    let application = service.application.as_ref().cloned().ok_or(Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "APPLICATION_PREPARATION_UNAVAILABLE",
    ))?;
    let slot = service
        .read_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "PROVER_CAPACITY_EXCEEDED"))?;
    let view = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        application.view(&job_id, &requester)
    })
    .await
    .map_err(|_| PrepError::Unavailable)??;
    Ok(Json(view))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Publish {
    attempt: u8,
    private_input_ref: String,
}

async fn publish(
    State(service): State<Arc<Service>>,
    Path(job_id): Path<String>,
    request: Request,
) -> Result<StatusCode, Error> {
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, 512)
        .await
        .map_err(|_| Error(StatusCode::PAYLOAD_TOO_LARGE, "PROVING_REQUEST_TOO_LARGE"))?;
    let requester = service
        .authorizer
        .authenticate(
            &parts.method,
            &parts.uri,
            &parts.headers,
            &bytes,
            unix_seconds(),
        )
        .ok_or(Error(
            StatusCode::UNAUTHORIZED,
            "PROVING_REQUEST_UNAUTHORIZED",
        ))?
        .to_owned();
    if !valid_id(&job_id) {
        return Err(PrepError::Invalid.into());
    }
    let publish: Publish = serde_json::from_slice(&bytes).map_err(|_| PrepError::Invalid)?;
    let application = service.application.as_ref().cloned().ok_or(Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "APPLICATION_PREPARATION_UNAVAILABLE",
    ))?;
    let record = service
        .jobs
        .lock()
        .await
        .get(&job_id, &requester)?
        .ok_or(Error(StatusCode::NOT_FOUND, "PROVING_JOB_NOT_FOUND"))?;
    if !matches!(record.outcome, Outcome::Completed { .. })
        || publish.attempt != record.job.attempt
        || publish.private_input_ref != record.job.private_input_ref
    {
        return Err(PrepError::Conflict.into());
    }
    let slot = service
        .read_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "PROVER_CAPACITY_EXCEEDED"))?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        application.publish(&record.job, &requester)
    })
    .await
    .map_err(|_| PrepError::Unavailable)??;
    Ok(StatusCode::NO_CONTENT)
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
    if let Some(record) = service
        .jobs
        .lock()
        .await
        .check_admission(&job, &requester)?
    {
        return Ok(Json(JobView::from(record)).into_response());
    }
    job.validate(now)?;
    if job.workflow == Workflow::Exit {
        if let Some(reason) = service.unavailable(job.workflow) {
            return Err(Error(StatusCode::SERVICE_UNAVAILABLE, reason));
        }
    }
    let slot = service
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "PROVER_CAPACITY_EXCEEDED"))?;
    let (slot, prepared_witness) = if let Some(application) = service.application.as_ref().cloned()
    {
        let job = job.clone();
        let requester = requester.clone();
        let (slot, witness) =
            tokio::task::spawn_blocking(move || (slot, application.witness(&job, &requester)))
                .await
                .map_err(|_| PrepError::Unavailable)?;
        (slot, Some(witness?))
    } else {
        (slot, None)
    };
    if let Some(reason) = service.unavailable(job.workflow) {
        return Err(Error(StatusCode::SERVICE_UNAVAILABLE, reason));
    }
    job.validate(unix_seconds())?;
    let accepted = JobRecord {
        job: job.clone(),
        requester: requester.clone(),
        outcome: Outcome::Running,
    };
    let store = service.jobs.lock().await;
    if let Some(record) = store.check_admission(&job, &requester)? {
        return Ok(Json(JobView::from(record)).into_response());
    }
    store.write(&accepted)?;
    drop(store);
    tokio::spawn(async move {
        let outcome = service.execute(&job, prepared_witness).await;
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

    fn signed_request(method: &str, path: &str, body: Vec<u8>) -> Request<Body> {
        let auth_expires = (unix_seconds() + 60).to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(&[0x17; 32]).unwrap();
        mac.update(
            format!("TSN_GPRU_JOB_AUTH_V1\n{method}\n{path}\nnode\n{auth_expires}\n").as_bytes(),
        );
        mac.update(&Sha256::digest(&body));
        Request::builder()
            .method(method)
            .uri(path)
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
        let rejected = app
            .oneshot(signed_request("POST", "/v1/jobs", body))
            .await
            .unwrap();
        assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(rejected.headers()[header::CACHE_CONTROL], "no-store");
        let json: serde_json::Value =
            serde_json::from_slice(&to_bytes(rejected.into_body(), 512).await.unwrap()).unwrap();
        assert_eq!(json["error"], "EXIT_PROVING_ARTIFACTS_UNAVAILABLE");
        assert_eq!(std::fs::read_dir(jobs_dir).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn authenticated_application_jobs_bind_preparation_and_recover_interrupted_attempts() {
        use crate::preparation::application::tests::epoch_request;
        use serde_json::{Value, json};

        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("manifest.json");
        std::fs::write(&config, br#"{"nativeWitnessDir":"unused","workflows":{}}"#).unwrap();
        let jobs_dir = root.path().join("jobs");
        let open = || {
            router(
                Service::new(
                    Authorizer::new("node".into(), &"17".repeat(32)).unwrap(),
                    Registry::load(&config).unwrap(),
                    JobStore::open(jobs_dir.clone()).unwrap(),
                    None,
                    root.path().to_path_buf(),
                    1,
                )
                .with_application(Some(
                    Application::open(
                        root.path().to_path_buf(),
                        root.path().join("prepared"),
                        &"44".repeat(32),
                    )
                    .unwrap(),
                )),
            )
        };
        async fn json_response(response: Response) -> Value {
            serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap()
        }
        let app = open();
        let deadline = unix_seconds() + 120;
        let body = epoch_request(root.path(), deadline);
        let prepare = || {
            signed_request(
                "POST",
                "/v1/preparations",
                serde_json::to_vec(&body).unwrap(),
            )
        };
        let first = app.clone().oneshot(prepare()).await.unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        let first = json_response(first).await;
        assert_eq!(first["transition"]["total"], "500");
        assert_eq!(
            json_response(app.clone().oneshot(prepare()).await.unwrap()).await,
            first
        );

        let mut job: ProvingJob = serde_json::from_value(json!({
            "jobId": first["jobId"], "workId": first["workId"],
            "workStateVersion": first["workStateVersion"], "workflow": first["workflow"],
            "circuit": first["circuit"], "expiresAt": deadline - 20, "attempt": 1,
            "publicInputs": first["publicInputs"], "memoCommitments": first["memoCommitments"],
            "privateInputRef": first["privateInputRef"], "resultFormat": "solana_groth16",
        }))
        .unwrap();
        let submit =
            |job: &ProvingJob| signed_request("POST", "/v1/jobs", serde_json::to_vec(job).unwrap());
        let publish = || {
            signed_request(
                "POST",
                "/v1/preparations/epoch-1/publish",
                serde_json::to_vec(
                    &json!({"attempt": 1, "privateInputRef": first["privateInputRef"]}),
                )
                .unwrap(),
            )
        };
        assert_eq!(
            app.clone().oneshot(publish()).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );

        job.public_inputs.swap(0, 1);
        let changed = app.clone().oneshot(submit(&job)).await.unwrap();
        assert_eq!(changed.status(), StatusCode::CONFLICT);
        assert_eq!(
            json_response(changed).await["error"],
            "SETTLEMENT_PREPARATION_CONFLICT"
        );
        job.public_inputs.swap(0, 1);
        let missing_artifacts = app.oneshot(submit(&job)).await.unwrap();
        assert_eq!(missing_artifacts.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            json_response(missing_artifacts).await["error"],
            "PROVING_ARTIFACTS_UNAVAILABLE"
        );

        // Simulate a persisted admission interrupted before its worker reports an outcome.
        JobStore::open(jobs_dir.clone())
            .unwrap()
            .write(&JobRecord {
                job: job.clone(),
                requester: "node".into(),
                outcome: Outcome::Running,
            })
            .unwrap();
        let app = open();
        let staged = app
            .clone()
            .oneshot(signed_request(
                "GET",
                "/v1/preparations/epoch-1",
                Vec::new(),
            ))
            .await
            .unwrap();
        assert_eq!(json_response(staged).await, first);
        assert_eq!(
            json_response(app.clone().oneshot(prepare()).await.unwrap()).await,
            first
        );
        let report = app
            .clone()
            .oneshot(signed_request("GET", "/v1/jobs/epoch-1", Vec::new()))
            .await
            .unwrap();
        let report = json_response(report).await;
        assert_eq!(report["status"], "failed");
        assert_eq!(report["code"], "INTERRUPTED");
        assert_eq!(report["retryable"], true);
        assert_eq!(report["privateInputRef"], first["privateInputRef"]);
        assert_eq!(report["statementPublicInputs"], first["publicInputs"]);
        assert_eq!(report["memoCommitments"], first["memoCommitments"]);
        assert_eq!(
            json_response(app.clone().oneshot(submit(&job)).await.unwrap()).await,
            report
        );
        assert_eq!(
            app.clone().oneshot(publish()).await.unwrap().status(),
            StatusCode::CONFLICT
        );
        job.attempt = 2;
        job.expires_at += 5;
        let retry = app.oneshot(submit(&job)).await.unwrap();
        assert_eq!(retry.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            json_response(retry).await["error"],
            "PROVING_ARTIFACTS_UNAVAILABLE"
        );
    }
}
