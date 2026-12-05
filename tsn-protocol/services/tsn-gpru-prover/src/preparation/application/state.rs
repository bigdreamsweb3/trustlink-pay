use super::PrepError;
use super::crypto::{self, Hashes, Point, Result, Scalar};
use ark_ff::Zero;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
#[cfg(unix)]
use std::fs::File;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const MAX_SNAPSHOT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_LEAVES: usize = 10_000;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct State {
    pub version: u8,
    pub heads: BTreeMap<String, Head>,
    pub nullifiers: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Head {
    pub sequence: String,
    pub memo_commitment: String,
    pub action_commitment: String,
    pub portfolio: BTreeMap<String, PointRecord>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PointRecord {
    x: Value,
    y: Value,
}

impl From<Point> for PointRecord {
    fn from(point: Point) -> Self {
        Self {
            x: Value::String(crypto::scalar_text(point.x)),
            y: Value::String(crypto::scalar_text(point.y)),
        }
    }
}

impl PointRecord {
    fn point(&self) -> Result<Point> {
        Point {
            x: crypto::field_value(&self.x)?,
            y: crypto::field_value(&self.y)?,
        }
        .checked(false)
    }
}

impl Head {
    pub fn empty() -> Self {
        Self {
            sequence: "0".into(),
            memo_commitment: "00".repeat(32),
            action_commitment: "00".repeat(32),
            portfolio: BTreeMap::new(),
        }
    }

    pub fn point(&self, token: u32) -> Result<Option<Point>> {
        self.portfolio
            .get(&token.to_string())
            .map(PointRecord::point)
            .transpose()
    }

    pub fn portfolio_tree(&self, hashes: &mut Hashes) -> Result<Sparse> {
        let mut leaves = HashMap::new();
        for (key, point) in &self.portfolio {
            let token = crypto::exact_u64(key)?;
            if token == 0 || token > u32::MAX.into() {
                return Err(PrepError::Invalid);
            }
            let point = point.point()?;
            leaves.insert(
                token.into(),
                hashes.hash(&[token.into(), point.x, point.y])?,
            );
        }
        Sparse::new(32, leaves, hashes)
    }
}

impl State {
    pub fn trees(&self, expected: Scalar, hashes: &mut Hashes) -> Result<(Sparse, Sparse)> {
        if self.version != 1 {
            return Err(PrepError::Invalid);
        }
        let mut heads = HashMap::new();
        for (key, head) in &self.heads {
            let key = crypto::hex_field(key)?;
            let sequence = crypto::exact_u64(&head.sequence)?;
            let memo = crypto::hex_field(&head.memo_commitment)?;
            let action = crypto::hex_field(&head.action_commitment)?;
            if sequence == 0 || memo.is_zero() || action.is_zero() {
                return Err(PrepError::Invalid);
            }
            let portfolio_root = head.portfolio_tree(hashes)?.root;
            let leaf = hashes.hash(&[key, sequence.into(), memo, action, portfolio_root])?;
            if heads.insert(crypto::index(key), leaf).is_some() {
                return Err(PrepError::Invalid);
            }
        }
        let mut spends = HashMap::new();
        for nullifier in &self.nullifiers {
            let nullifier = crypto::hex_field(nullifier)?;
            let key = hashes.hash(&[nullifier])?;
            if nullifier.is_zero() || spends.insert(crypto::index(key), key).is_some() {
                return Err(PrepError::Invalid);
            }
        }
        let heads = Sparse::new(128, heads, hashes)?;
        let spends = Sparse::new(128, spends, hashes)?;
        if hashes.hash(&[heads.root, spends.root])? != expected {
            return Err(PrepError::Invalid);
        }
        Ok((heads, spends))
    }
}

pub struct Sparse {
    levels: Vec<HashMap<u128, Scalar>>,
    zeros: Vec<Scalar>,
    pub root: Scalar,
}

impl Sparse {
    pub fn new(
        depth: usize,
        mut leaves: HashMap<u128, Scalar>,
        hashes: &mut Hashes,
    ) -> Result<Self> {
        if depth == 0
            || depth > 128
            || (depth < 128 && leaves.keys().any(|key| *key >= 1u128 << depth))
        {
            return Err(PrepError::Invalid);
        }
        leaves.retain(|_, value| !value.is_zero());
        let mut levels = vec![leaves];
        let mut zeros = vec![Scalar::zero()];
        for level in 0..depth {
            let previous = zeros[level];
            let next = hashes.hash(&[previous, previous])?;
            zeros.push(next);
            let nodes = &levels[level];
            let mut parents = HashMap::new();
            for parent in nodes.keys().map(|index| index >> 1).collect::<HashSet<_>>() {
                let left = nodes.get(&(parent << 1)).copied().unwrap_or(previous);
                let right = nodes.get(&((parent << 1) | 1)).copied().unwrap_or(previous);
                let value = hashes.hash(&[left, right])?;
                if value != next {
                    parents.insert(parent, value);
                }
            }
            levels.push(parents);
        }
        let root = levels[depth].get(&0).copied().unwrap_or(zeros[depth]);
        Ok(Self {
            levels,
            zeros,
            root,
        })
    }

    pub fn get(&self, index: u128) -> Option<Scalar> {
        self.levels[0].get(&index).copied()
    }

    pub fn siblings(&self, mut index: u128) -> Vec<Scalar> {
        self.levels[..self.levels.len() - 1]
            .iter()
            .zip(&self.zeros)
            .map(|(nodes, zero)| {
                let sibling = nodes.get(&(index ^ 1)).copied().unwrap_or(*zero);
                index >>= 1;
                sibling
            })
            .collect()
    }

    pub fn insert(
        &mut self,
        mut index: u128,
        mut value: Scalar,
        hashes: &mut Hashes,
    ) -> Result<()> {
        let depth = self.levels.len() - 1;
        if depth < 128 && index >= 1u128 << depth {
            return Err(PrepError::Invalid);
        }
        for level in 0..=depth {
            let nodes = &mut self.levels[level];
            if value == self.zeros[level] {
                nodes.remove(&index);
            } else {
                nodes.insert(index, value);
            }
            if level < depth {
                let sibling = nodes
                    .get(&(index ^ 1))
                    .copied()
                    .unwrap_or(self.zeros[level]);
                value = hashes.hash(&if index & 1 == 0 {
                    [value, sibling]
                } else {
                    [sibling, value]
                })?;
                index >>= 1;
            }
        }
        self.root = value;
        Ok(())
    }
}

#[cfg(test)]
pub fn path_root(
    mut leaf: Scalar,
    mut index: u128,
    path: &[Scalar],
    hashes: &mut Hashes,
) -> Result<Scalar> {
    for &sibling in path {
        leaf = hashes.hash(&if index & 1 == 0 {
            [leaf, sibling]
        } else {
            [sibling, leaf]
        })?;
        index >>= 1;
    }
    Ok(leaf)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    lookup_commitment: String,
    gpru_elgamal_key_commitment: String,
    gpru_balance_scan_public_key_x: String,
    gpru_balance_scan_public_key_y: String,
    policy_commitment: String,
    gpru_elgamal_public_key: String,
    pub owner_pubkey_hash: String,
}

pub struct RouteFields {
    pub lookup: Scalar,
    pub key: Scalar,
    pub policy: Scalar,
    pub scan: Point,
    pub record_key: [u8; 32],
}

impl Route {
    pub fn key_commitment(&self) -> &str {
        &self.gpru_elgamal_key_commitment
    }

    pub fn fields(&self) -> Result<RouteFields> {
        let record_key = crypto::raw::<32>(&self.gpru_elgamal_public_key)?;
        let key = crypto::raw::<32>(&self.gpru_elgamal_key_commitment)?;
        if crypto::sha(&[b"TSN_GPRU_ELGAMAL_KEY_COMMITMENT_V1\0", &[1], &record_key]) != key {
            return Err(PrepError::Invalid);
        }
        crypto::raw::<32>(&self.owner_pubkey_hash)?;
        Ok(RouteFields {
            lookup: crypto::reduce(&crypto::raw::<32>(&self.lookup_commitment)?),
            key: crypto::reduce(&key),
            policy: crypto::reduce(&crypto::raw::<32>(&self.policy_commitment)?),
            scan: Point {
                x: crypto::hex_field(&self.gpru_balance_scan_public_key_x)?,
                y: crypto::hex_field(&self.gpru_balance_scan_public_key_y)?,
            }
            .checked(true)?,
            record_key,
        })
    }
}

impl RouteFields {
    pub fn leaf(&self, hashes: &mut Hashes) -> Result<Scalar> {
        hashes.hash(&[self.lookup, self.key, self.scan.x, self.scan.y, self.policy])
    }
}

#[derive(Serialize, Deserialize)]
pub struct Candidate {
    pub root: String,
    pub state: State,
}

#[derive(Serialize, Deserialize)]
pub struct Opening {
    pub commitment: String,
    pub record: OpeningRecord,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpeningRecord {
    pub version: u8,
    pub token_id: u32,
    pub amount: String,
    pub blinding: String,
    pub nullifier: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Leaves {
    version: u8,
    leaves: Vec<Value>,
}

pub struct Snapshots {
    directory: PathBuf,
}

impl Snapshots {
    pub fn open(directory: PathBuf) -> Result<Self> {
        if !fs::symlink_metadata(&directory).is_ok_and(|entry| entry.is_dir()) {
            return Err(PrepError::Unavailable);
        }
        Ok(Self {
            directory: directory
                .canonicalize()
                .map_err(|_| PrepError::Unavailable)?,
        })
    }

    pub fn state(&self, root: &str) -> Result<State> {
        crypto::hex_field(root)?;
        read_json(
            &self.directory.join(format!("tcap-{root}.json")),
            MAX_SNAPSHOT_BYTES,
        )
    }

    pub fn tip(&self, root: &str, hashes: &mut Hashes) -> Result<(Sparse, Vec<Scalar>)> {
        self.leaves("tip", root, None, hashes)
    }

    pub fn funding(
        &self,
        root: &str,
        count: usize,
        hashes: &mut Hashes,
    ) -> Result<(Sparse, Vec<Scalar>)> {
        if count == 0 {
            return Err(PrepError::Invalid);
        }
        self.leaves("funding", root, Some(count), hashes)
    }

    fn leaves(
        &self,
        kind: &str,
        root: &str,
        count: Option<usize>,
        hashes: &mut Hashes,
    ) -> Result<(Sparse, Vec<Scalar>)> {
        let expected = crypto::hex_field(root)?;
        let input: Leaves = read_json(
            &self.directory.join(format!("{kind}-{root}.json")),
            MAX_SNAPSHOT_BYTES,
        )?;
        if input.version != 1
            || input.leaves.len() > MAX_LEAVES
            || count.is_some_and(|count| count != input.leaves.len())
        {
            return Err(PrepError::Invalid);
        }
        let leaves = input
            .leaves
            .iter()
            .map(crypto::field_value)
            .collect::<Result<Vec<_>>>()?;
        if leaves.iter().any(Zero::is_zero) {
            return Err(PrepError::Invalid);
        }
        let tree = Sparse::new(
            32,
            leaves
                .iter()
                .enumerate()
                .map(|(i, &x)| (i as u128, x))
                .collect(),
            hashes,
        )?;
        if tree.root != expected {
            return Err(PrepError::Invalid);
        }
        Ok((tree, leaves))
    }

    pub fn opening(&self, commitment: &str) -> Result<OpeningRecord> {
        crypto::hex_field(commitment)?;
        let folder = self.directory.join("credit-openings");
        if !fs::symlink_metadata(&folder).is_ok_and(|entry| entry.is_dir()) {
            return Err(PrepError::Unavailable);
        }
        read_json(&folder.join(format!("{commitment}.json")), 4096)
    }

    pub fn publish(&self, candidate: Option<&Candidate>, opening: Option<&Opening>) -> Result<()> {
        if let Some(opening) = opening {
            crypto::hex_field(&opening.commitment)?;
            let folder = self.directory.join("credit-openings");
            crate::jobs::create_private_dir(&folder).map_err(|_| PrepError::Unavailable)?;
            if !fs::symlink_metadata(&folder).is_ok_and(|entry| entry.is_dir()) {
                return Err(PrepError::Unavailable);
            }
            publish_json(
                &folder,
                format!("{}.json", opening.commitment),
                &opening.record,
            )?;
        }
        if let Some(candidate) = candidate {
            crypto::hex_field(&candidate.root)?;
            publish_json(
                &self.directory,
                format!("tcap-{}.json", candidate.root),
                &candidate.state,
            )?;
        }
        Ok(())
    }
}

pub(super) fn read_bytes(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(not(unix))]
    if !fs::symlink_metadata(path).is_ok_and(|entry| entry.is_file()) {
        return Err(PrepError::Unavailable);
    }
    let file = options.open(path).map_err(|_| PrepError::Unavailable)?;
    let metadata = file.metadata().map_err(|_| PrepError::Unavailable)?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(PrepError::Invalid);
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| PrepError::Unavailable)?;
    if bytes.len() as u64 > limit {
        return Err(PrepError::Invalid);
    }
    Ok(bytes)
}

fn read_json<T: DeserializeOwned>(path: &Path, limit: u64) -> Result<T> {
    serde_json::from_slice(&read_bytes(path, limit)?).map_err(|_| PrepError::Invalid)
}

fn publish_json(folder: &Path, name: String, value: &impl Serialize) -> Result<()> {
    let data = serde_json::to_vec(&serde_json::to_value(value).map_err(|_| PrepError::Invalid)?)
        .map_err(|_| PrepError::Invalid)?;
    let mut staged = NamedTempFile::new_in(folder).map_err(|_| PrepError::Unavailable)?;
    staged
        .write_all(&data)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|_| PrepError::Unavailable)?;
    let target = folder.join(name);
    if let Err(error) = staged.persist_noclobber(&target) {
        if error.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(PrepError::Unavailable);
        }
        if read_bytes(&target, MAX_SNAPSHOT_BYTES)? != data {
            return Err(PrepError::Conflict);
        }
    }
    #[cfg(unix)]
    File::open(folder)
        .and_then(|dir| dir.sync_all())
        .map_err(|_| PrepError::Unavailable)?;
    Ok(())
}
