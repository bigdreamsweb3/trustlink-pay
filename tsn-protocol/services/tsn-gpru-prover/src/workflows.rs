use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const RAPIDSNARK_REVISION: &str = "2921b0eb33369f4d329a6902e97959246b802e6c";
const MANIFEST_LIMIT: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Workflow {
    Credit,
    Debit,
    Epoch,
    Exit,
}

impl Workflow {
    pub const ALL: [Self; 4] = [Self::Credit, Self::Debit, Self::Epoch, Self::Exit];

    pub const fn circuit(self) -> &'static str {
        match self {
            Self::Credit => "hidden_head_v1",
            Self::Debit => "hidden_head_tin_debit_v1",
            Self::Epoch => "tcap_epoch_v1",
            Self::Exit => "hidden_head_tin_exit_v1",
        }
    }

    pub const fn public_inputs(self) -> usize {
        match self {
            Self::Credit => 13,
            Self::Debit => 26,
            Self::Epoch => 5,
            Self::Exit => 21,
        }
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires the retained development calculators and keys"]
fn loads_retained_development_registry() {
    let config =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("config/retained-development.json");
    let registry = Registry::load(&config).unwrap();
    for workflow in [Workflow::Credit, Workflow::Debit, Workflow::Epoch] {
        assert!(registry.get(workflow).is_some(), "{workflow:?}");
    }
    assert!(registry.witness_calculator(Workflow::Exit).is_some());
    assert!(registry.get(Workflow::Exit).is_none());
}

#[derive(Clone, Debug)]
pub struct Artifacts {
    pub calculator: PathBuf,
    pub rapidsnark: PathBuf,
    pub zkey: PathBuf,
    pub verification_key: PathBuf,
}

pub struct Registry {
    proving: HashMap<Workflow, Artifacts>,
    calculators: HashMap<Workflow, PathBuf>,
}

#[derive(Debug, thiserror::Error)]
pub enum RegistryError {
    #[error("unable to read the prover registry configuration")]
    ConfigRead,
    #[error("invalid prover registry configuration: {0}")]
    Config(#[source] serde_json::Error),
    #[error("the selected native witness build is missing its COMPLETE marker")]
    IncompleteWitnessBuild,
    #[error("Rapidsnark does not match the required revision or executable digest")]
    RapidsnarkMismatch,
    #[error("{0:?} has missing or incompatible {1}")]
    Artifact(Workflow, &'static str),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    native_witness_dir: PathBuf,
    rapidsnark: Option<RapidsnarkConfig>,
    workflows: HashMap<Workflow, WorkflowConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RapidsnarkConfig {
    executable: PathBuf,
    sha256: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkflowConfig {
    witness_manifest_sha256: String,
    keys: Option<KeyConfig>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct KeyConfig {
    proving_key: PathBuf,
    verification_key: PathBuf,
    metadata: PathBuf,
    metadata_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyMetadata {
    circuit: String,
    curve: String,
    public_inputs: Option<usize>,
    r1cs_sha256: String,
    proving_key_sha256: String,
    verification_key_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerificationKey {
    protocol: String,
    curve: String,
    n_public: usize,
    #[serde(rename = "IC")]
    ic: Vec<serde_json::Value>,
}

impl Registry {
    pub fn load(path: &Path) -> Result<Self, RegistryError> {
        let config = read_small_file(path).map_err(|_| RegistryError::ConfigRead)?;
        let config: Config = serde_json::from_slice(&config).map_err(RegistryError::Config)?;
        let base = path.parent().unwrap_or_else(|| Path::new("."));
        let witness_dir = base.join(config.native_witness_dir);

        if !config.workflows.is_empty() && !witness_dir.join("COMPLETE").is_file() {
            return Err(RegistryError::IncompleteWitnessBuild);
        }
        let rapidsnark = config
            .rapidsnark
            .map(|pin| {
                if pin.revision != RAPIDSNARK_REVISION {
                    return Err(RegistryError::RapidsnarkMismatch);
                }
                pinned_file(&base.join(pin.executable), &pin.sha256)
                    .map_err(|_| RegistryError::RapidsnarkMismatch)
            })
            .transpose()?;

        let mut registry = Self {
            proving: HashMap::new(),
            calculators: HashMap::new(),
        };
        for workflow in Workflow::ALL {
            let Some(entry) = config.workflows.get(&workflow) else {
                continue;
            };
            let (calculator, r1cs) = load_witness_calculator(
                &witness_dir.join(workflow.circuit()),
                workflow,
                &entry.witness_manifest_sha256,
            )?;
            registry.calculators.insert(workflow, calculator.clone());
            if let Some(keys) = &entry.keys {
                let (zkey, verification_key) = load_key_set(base, workflow, &r1cs, keys)?;
                if let Some(rapidsnark) = &rapidsnark {
                    registry.proving.insert(
                        workflow,
                        Artifacts {
                            calculator,
                            rapidsnark: rapidsnark.clone(),
                            zkey,
                            verification_key,
                        },
                    );
                }
            }
        }
        Ok(registry)
    }

    pub fn get(&self, workflow: Workflow) -> Option<&Artifacts> {
        self.proving.get(&workflow)
    }

    pub fn witness_calculator(&self, workflow: Workflow) -> Option<&Path> {
        self.calculators.get(&workflow).map(PathBuf::as_path)
    }
}

fn load_witness_calculator(
    directory: &Path,
    workflow: Workflow,
    pin: &str,
) -> Result<(PathBuf, String), RegistryError> {
    let error = || RegistryError::Artifact(workflow, "native witness manifest");
    let manifest = pinned_small_file(&directory.join("SHA256SUMS"), pin).map_err(|_| error())?;
    let manifest = std::str::from_utf8(&manifest).map_err(|_| error())?;
    let mut entries = HashMap::new();
    for line in manifest.lines() {
        let (digest, name) = line.split_once("  ").ok_or_else(error)?;
        if !is_digest(digest) || entries.insert(name, digest).is_some() {
            return Err(error());
        }
    }
    let select = |name: &str| entries.get(name).copied().ok_or_else(error);
    let r1cs = select("main_c.r1cs")?;
    let calculator = pinned_file(
        &directory.join("main_c_cpp/main_c"),
        select("main_c_cpp/main_c")?,
    )
    .map_err(|_| RegistryError::Artifact(workflow, "native witness calculator"))?;
    let mut sibling = calculator.as_os_str().to_os_string();
    sibling.push(".dat");
    let data = pinned_file(Path::new(&sibling), select("main_c_cpp/main_c.dat")?)
        .map_err(|_| RegistryError::Artifact(workflow, "native witness data"))?;
    if directory.join("main_c_cpp/main_c.dat").canonicalize().ok() != Some(data) {
        return Err(RegistryError::Artifact(workflow, "native witness data"));
    }
    pinned_file(&directory.join("main_c.r1cs"), r1cs)
        .map_err(|_| RegistryError::Artifact(workflow, "native witness R1CS"))?;
    Ok((calculator, r1cs.to_owned()))
}

fn load_key_set(
    base: &Path,
    workflow: Workflow,
    r1cs: &str,
    config: &KeyConfig,
) -> Result<(PathBuf, PathBuf), RegistryError> {
    let metadata = pinned_small_file(&base.join(&config.metadata), &config.metadata_sha256)
        .map_err(|_| RegistryError::Artifact(workflow, "key metadata"))?;
    let metadata: KeyMetadata = serde_json::from_slice(&metadata)
        .map_err(|_| RegistryError::Artifact(workflow, "key metadata"))?;
    if metadata.circuit != workflow.circuit()
        || metadata.curve != "bn128"
        || metadata
            .public_inputs
            .is_some_and(|count| count != workflow.public_inputs())
        || workflow == Workflow::Exit
            && metadata.public_inputs != Some(Workflow::Exit.public_inputs())
        || metadata.r1cs_sha256 != r1cs
    {
        return Err(RegistryError::Artifact(workflow, "key metadata"));
    }

    let zkey = pinned_file(
        &base.join(&config.proving_key),
        &metadata.proving_key_sha256,
    )
    .map_err(|_| RegistryError::Artifact(workflow, "proving key"))?;
    let verification_key = base
        .join(&config.verification_key)
        .canonicalize()
        .map_err(|_| RegistryError::Artifact(workflow, "verification key"))?;
    let vk = pinned_small_file(&verification_key, &metadata.verification_key_sha256)
        .map_err(|_| RegistryError::Artifact(workflow, "verification key"))?;
    let vk: VerificationKey = serde_json::from_slice(&vk)
        .map_err(|_| RegistryError::Artifact(workflow, "verification key"))?;
    if vk.protocol != "groth16"
        || vk.curve != "bn128"
        || vk.n_public != workflow.public_inputs()
        || vk.ic.len() != vk.n_public + 1
    {
        return Err(RegistryError::Artifact(workflow, "verification key"));
    }
    Ok((zkey, verification_key))
}

fn pinned_file(path: &Path, digest: &str) -> io::Result<PathBuf> {
    let path = path.canonicalize()?;
    let mut file = open_regular_nonempty(&path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    verify_digest(hex::encode(hash.finalize()), digest)?;
    Ok(path)
}

fn pinned_small_file(path: &Path, digest: &str) -> io::Result<Vec<u8>> {
    let bytes = read_small_file(path)?;
    verify_digest(hex::encode(Sha256::digest(&bytes)), digest)?;
    Ok(bytes)
}

fn verify_digest(actual: String, expected: &str) -> io::Result<()> {
    if actual != expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "digest mismatch",
        ));
    }
    Ok(())
}

fn read_small_file(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    open_regular_nonempty(path)?
        .take((MANIFEST_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MANIFEST_LIMIT {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "file too large"));
    }
    Ok(bytes)
}

fn open_regular_nonempty(path: &Path) -> io::Result<File> {
    let metadata = path.metadata()?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid file"));
    }
    File::open(path)
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::{Value, json};
    use tempfile::TempDir;

    use super::*;

    struct Fixture {
        directory: TempDir,
        config: Value,
    }

    impl Fixture {
        fn new() -> Self {
            let fixture = Self {
                directory: tempfile::tempdir().unwrap(),
                config: json!({
                    "nativeWitnessDir": "witness",
                    "rapidsnark": {
                        "executable": "prover",
                        "sha256": digest(b"prover"),
                        "revision": RAPIDSNARK_REVISION,
                    },
                    "workflows": {},
                }),
            };
            fixture.write("prover", b"prover");
            fixture.write("witness/COMPLETE", b"");
            fixture
        }

        fn write(&self, file: &str, content: &[u8]) -> PathBuf {
            let path = self.directory.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            path
        }

        fn add_witness(&mut self, name: &str, workflow: Workflow) {
            let mut manifest = String::new();
            for (path, content) in [
                ("main_c.r1cs", &b"circuit"[..]),
                ("main_c_cpp/main_c.dat", &b"witness data"[..]),
                ("main_c_cpp/main_c", &b"calculator"[..]),
            ] {
                self.write(&format!("witness/{}/{path}", workflow.circuit()), content);
                manifest.push_str(&format!("{}  {path}\n", digest(content)));
            }
            self.write(
                &format!("witness/{}/SHA256SUMS", workflow.circuit()),
                manifest.as_bytes(),
            );
            self.config["workflows"][name] = json!({
                "witnessManifestSha256": digest(manifest.as_bytes()),
            });
        }

        fn add_credit_keys(&mut self, r1cs: &[u8], count: usize) {
            let vk = serde_json::to_vec(&json!({
                "protocol": "groth16", "curve": "bn128", "nPublic": count,
                "IC": vec![Value::Null; count + 1],
            }))
            .unwrap();
            let metadata = serde_json::to_vec(&json!({
                "circuit": "hidden_head_v1", "curve": "bn128",
                "r1csSha256": digest(r1cs), "provingKeySha256": digest(b"key"),
                "verificationKeySha256": digest(&vk),
            }))
            .unwrap();
            self.write("credit.zkey", b"key");
            self.write("credit-vk.json", &vk);
            self.write("credit-metadata.json", &metadata);
            self.config["workflows"]["credit"]["keys"] = json!({
                "provingKey": "credit.zkey", "verificationKey": "credit-vk.json",
                "metadata": "credit-metadata.json", "metadataSha256": digest(&metadata),
            });
        }

        fn load(&self) -> Result<Registry, RegistryError> {
            let path = self.write("registry.json", &serde_json::to_vec(&self.config).unwrap());
            Registry::load(&path)
        }
    }

    fn digest(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    #[test]
    fn loads_pinned_credit_and_keeps_exit_proving_unavailable() {
        let mut fixture = Fixture::new();
        fixture.add_witness("credit", Workflow::Credit);
        fixture.add_witness("exit", Workflow::Exit);
        fixture.add_credit_keys(b"circuit", Workflow::Credit.public_inputs());
        let registry = fixture.load().unwrap();
        let credit = registry.get(Workflow::Credit).unwrap();
        assert_eq!(credit.zkey.file_name().unwrap(), "credit.zkey");
        assert_eq!(credit.calculator.file_name().unwrap(), "main_c");
        assert_eq!(credit.rapidsnark.file_name().unwrap(), "prover");
        assert_eq!(
            credit.verification_key.file_name().unwrap(),
            "credit-vk.json"
        );
        assert!(registry.witness_calculator(Workflow::Exit).is_some());
        assert!(registry.get(Workflow::Exit).is_none());
        assert!(registry.get(Workflow::Debit).is_none());
    }

    #[test]
    fn exit_refuses_a_key_set_from_another_circuit() {
        let mut fixture = Fixture::new();
        fixture.add_witness("credit", Workflow::Credit);
        fixture.add_witness("exit", Workflow::Exit);
        fixture.add_credit_keys(b"circuit", Workflow::Credit.public_inputs());
        fixture.config["workflows"]["exit"]["keys"] =
            fixture.config["workflows"]["credit"]["keys"].clone();
        assert!(matches!(
            fixture.load(),
            Err(RegistryError::Artifact(Workflow::Exit, "key metadata"))
        ));
    }

    #[test]
    fn rejects_key_set_from_another_circuit_build() {
        let mut fixture = Fixture::new();
        fixture.add_witness("credit", Workflow::Credit);
        fixture.add_credit_keys(b"different circuit", Workflow::Credit.public_inputs());
        assert!(matches!(
            fixture.load(),
            Err(RegistryError::Artifact(Workflow::Credit, "key metadata"))
        ));
    }

    #[test]
    fn rejects_verification_key_with_another_workflows_input_count() {
        let mut fixture = Fixture::new();
        fixture.add_witness("credit", Workflow::Credit);
        fixture.add_credit_keys(b"circuit", Workflow::Epoch.public_inputs());
        assert!(matches!(
            fixture.load(),
            Err(RegistryError::Artifact(
                Workflow::Credit,
                "verification key"
            ))
        ));
    }

    #[test]
    fn rejects_substituted_calculator_data() {
        let mut fixture = Fixture::new();
        fixture.add_witness("debit", Workflow::Debit);
        fixture.write(
            "witness/hidden_head_tin_debit_v1/main_c_cpp/main_c.dat",
            b"different witness data",
        );
        assert!(matches!(
            fixture.load(),
            Err(RegistryError::Artifact(
                Workflow::Debit,
                "native witness data"
            ))
        ));
    }

    #[test]
    fn rejects_unapproved_rapidsnark_revision() {
        let mut fixture = Fixture::new();
        fixture.config["rapidsnark"]["revision"] = json!("main");
        assert!(matches!(
            fixture.load(),
            Err(RegistryError::RapidsnarkMismatch)
        ));
    }
}
