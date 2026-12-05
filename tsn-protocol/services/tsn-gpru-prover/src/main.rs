use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;
use tsn_gpru_prover::api::{Service, router};
use tsn_gpru_prover::authorization::Authorizer;
use tsn_gpru_prover::jobs::JobStore;
use tsn_gpru_prover::preparation::PreparedFixtures;
use tsn_gpru_prover::preparation::application::Application;
use tsn_gpru_prover::workflows::Registry;

fn required(name: &'static str) -> Result<String, Box<dyn std::error::Error>> {
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Missing required setting {name}").into())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let listen: SocketAddr = env::var("GPRU_PROVER_LISTEN_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8170".into())
        .parse()
        .map_err(|_| "Invalid GPRU_PROVER_LISTEN_ADDR")?;
    let max_active_jobs: usize = env::var("GPRU_PROVER_MAX_ACTIVE_JOBS")
        .unwrap_or_else(|_| "1".into())
        .parse()
        .map_err(|_| "Invalid GPRU_PROVER_MAX_ACTIVE_JOBS")?;
    if max_active_jobs == 0 || max_active_jobs > tokio::sync::Semaphore::MAX_PERMITS {
        return Err("Invalid GPRU_PROVER_MAX_ACTIVE_JOBS".into());
    }
    let authorizer = Authorizer::new(
        required("GPRU_PROVER_REQUESTER")?,
        &required("GPRU_PROVER_AUTH_KEY_HEX")?,
    )?;
    let manifest = PathBuf::from(required("GPRU_PROVER_MANIFEST")?);
    let registry = Registry::load(&manifest)?;
    let state = PathBuf::from(required("GPRU_PROVER_STATE_DIR")?);
    let jobs = JobStore::open(state.join("jobs"))?;
    let fixtures = match env::var_os("GPRU_PROVER_FIXTURE_DIR") {
        Some(path) if listen.ip().is_loopback() => Some(PreparedFixtures::open(path.into())?),
        Some(_) => return Err("Prepared fixture mode requires a loopback listener".into()),
        None => None,
    };
    let application = match env::var_os("GPRU_PROVER_SNAPSHOT_DIR") {
        Some(path) if fixtures.is_none() && listen.ip().is_loopback() => Some(Application::open(
            path.into(),
            state.join("preparations"),
            &required("GPRU_PROVER_PREPARATION_KEY_HEX")?,
        )?),
        Some(_) => return Err(
            "Application preparation requires a loopback listener and a separate fixture process"
                .into(),
        ),
        None => None,
    };
    let scratch_parent = if cfg!(target_os = "linux") {
        PathBuf::from("/dev/shm")
    } else {
        env::temp_dir()
    };
    let scratch = tempfile::Builder::new()
        .prefix("tsn-gpru-prover-")
        .tempdir_in(scratch_parent)?;
    let listener = tokio::net::TcpListener::bind(listen).await?;
    axum::serve(
        listener,
        router(
            Service::new(
                authorizer,
                registry,
                jobs,
                fixtures,
                scratch.path().to_path_buf(),
                max_active_jobs,
            )
            .with_application(application),
        ),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    if let Ok(mut terminate) =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
    {
        tokio::select! {
            _ = terminate.recv() => {},
            _ = tokio::signal::ctrl_c() => {},
        }
        return;
    }
    let _ = tokio::signal::ctrl_c().await;
}
