use super::PrepError;
use ark_bn254::Fr;
use ark_ff::{BigInteger, Field, PrimeField, Zero};
use ed25519_dalek::{Signature, VerifyingKey};
use light_poseidon::{Poseidon, PoseidonHasher};
use num_bigint::BigUint;
use rand::RngCore;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

pub type Scalar = Fr;
pub type Result<T> = std::result::Result<T, PrepError>;

pub static SUBORDER: LazyLock<BigUint> = LazyLock::new(|| {
    number("2736030358979909402780800718157159386076813972158567259200215660948447373041")
});
static MODULUS: LazyLock<BigUint> = LazyLock::new(|| {
    number("21888242871839275222246405745257275088548364400416034343698204186575808495617")
});
pub static BASE: LazyLock<Point> = LazyLock::new(|| Point {
    x: constant("5299619240641551281634865583518297030282874472190772894086521144482721001553"),
    y: constant("16950150798460657717958625567821834550301663161624707787222815936182638968203"),
});
pub static BLINDING_BASE: LazyLock<Point> = LazyLock::new(|| Point {
    x: constant("9398968040714586016327675940839568983565095581299035530848626576251201023018"),
    y: constant("15860466305030097496204584978173195991965382154782248789896917824218270823860"),
});

pub fn number(value: &str) -> BigUint {
    BigUint::parse_bytes(value.as_bytes(), 10).expect("valid decimal constant")
}

pub fn constant(value: &str) -> Scalar {
    decimal(value).expect("canonical BN254 constant")
}

pub fn decimal(text: &str) -> Result<Scalar> {
    crate::engine::scalar_bytes(text)
        .map(|bytes| reduce(&bytes))
        .map_err(|_| PrepError::Invalid)
}

pub fn field_value(value: &Value) -> Result<Scalar> {
    match value {
        Value::String(value) => decimal(value),
        Value::Number(value) => decimal(&value.to_string()),
        _ => Err(PrepError::Invalid),
    }
}

pub fn raw<const N: usize>(value: &str) -> Result<[u8; N]> {
    if value.len() != N * 2
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(PrepError::Invalid);
    }
    let mut bytes = [0; N];
    hex::decode_to_slice(value, &mut bytes).map_err(|_| PrepError::Invalid)?;
    Ok(bytes)
}

pub fn pubkey(value: &str) -> Result<[u8; 32]> {
    if !(32..=44).contains(&value.len()) {
        return Err(PrepError::Invalid);
    }
    let decoded = bs58::decode(value)
        .into_vec()
        .map_err(|_| PrepError::Invalid)?;
    let bytes: [u8; 32] = decoded.try_into().map_err(|_| PrepError::Invalid)?;
    if bs58::encode(bytes).into_string() != value {
        return Err(PrepError::Invalid);
    }
    Ok(bytes)
}

pub fn hex_field(text: &str) -> Result<Scalar> {
    let bytes = raw::<32>(text)?;
    let element = reduce(&bytes);
    if field_bytes(element) != bytes {
        return Err(PrepError::Invalid);
    }
    Ok(element)
}

pub fn reduce(bytes: &[u8]) -> Scalar {
    Scalar::from_be_bytes_mod_order(bytes)
}

pub fn field_bytes(value: Scalar) -> [u8; 32] {
    value
        .into_bigint()
        .to_bytes_be()
        .try_into()
        .expect("BN254 scalar width")
}

pub fn scalar_hex(value: Scalar) -> String {
    hex::encode(field_bytes(value))
}
pub fn bigint(value: Scalar) -> BigUint {
    BigUint::from_bytes_be(&field_bytes(value))
}
pub fn scalar_text(value: Scalar) -> String {
    bigint(value).to_string()
}
pub fn index(value: Scalar) -> u128 {
    u128::from_be_bytes(field_bytes(value)[16..].try_into().unwrap())
}

pub fn exact_u64(value: &str) -> Result<u64> {
    let number = value.parse::<u64>().map_err(|_| PrepError::Invalid)?;
    if number.to_string() != value {
        return Err(PrepError::Invalid);
    }
    Ok(number)
}

pub fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut sum = Sha256::new();
    for bytes in parts {
        sum.update(bytes);
    }
    sum.finalize().into()
}

pub fn authenticated_message(owner: &str, public: &str, sig: &str, message: &[u8]) -> Result<()> {
    let public = raw::<32>(public)?;
    if sha(&[&public]) != raw::<32>(owner)? {
        return Err(PrepError::Invalid);
    }
    let key = VerifyingKey::from_bytes(&public).map_err(|_| PrepError::Invalid)?;
    let signature = Signature::from_bytes(&raw::<64>(sig)?);
    key.verify_strict(message, &signature)
        .map_err(|_| PrepError::Invalid)
}

pub fn bytes<const N: usize>(rng: &mut impl RngCore) -> Result<[u8; N]> {
    let mut result = [0; N];
    rng.try_fill_bytes(&mut result)
        .map_err(|_| PrepError::Unavailable)?;
    Ok(result)
}

pub fn sample(rng: &mut impl RngCore, limit: &BigUint) -> Result<Scalar> {
    loop {
        let mut data = bytes::<32>(rng)?;
        data[0] &= 255 >> (256 - limit.bits());
        let value = BigUint::from_bytes_be(&data);
        if !value.is_zero() && &value < limit {
            return Ok(reduce(&data));
        }
    }
}

pub fn random_field(rng: &mut impl RngCore) -> Result<Scalar> {
    sample(rng, &MODULUS)
}

pub struct Hashes(Vec<Poseidon<Fr>>);

impl Hashes {
    pub fn new() -> Result<Self> {
        (1..=5)
            .map(|arity| Poseidon::<Fr>::new_circom(arity).map_err(|_| PrepError::Invalid))
            .collect::<Result<Vec<_>>>()
            .map(Self)
    }

    pub fn hash(&mut self, values: &[Scalar]) -> Result<Scalar> {
        values
            .len()
            .checked_sub(1)
            .and_then(|i| self.0.get_mut(i))
            .ok_or(PrepError::Invalid)?
            .hash(values)
            .map_err(|_| PrepError::Invalid)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub x: Scalar,
    pub y: Scalar,
}

impl Point {
    pub fn identity() -> Self {
        Self {
            x: 0u64.into(),
            y: 1u64.into(),
        }
    }

    pub fn checked(self, forbid_identity: bool) -> Result<Self> {
        let x2 = self.x.square();
        let y2 = self.y.square();
        if Scalar::from(168700u64) * x2 + y2
            != Scalar::from(1u64) + Scalar::from(168696u64) * x2 * y2
            || (forbid_identity && self == Self::identity())
            || self.mul(&SUBORDER)? != Self::identity()
        {
            return Err(PrepError::Invalid);
        }
        Ok(self)
    }

    pub fn add(self, other: Self) -> Result<Self> {
        let one = Scalar::from(1u64);
        let term = Scalar::from(168696u64) * self.x * other.x * self.y * other.y;
        Ok(Self {
            x: (self.x * other.y + self.y * other.x)
                * (one + term).inverse().ok_or(PrepError::Invalid)?,
            y: (self.y * other.y - Scalar::from(168700u64) * self.x * other.x)
                * (one - term).inverse().ok_or(PrepError::Invalid)?,
        })
    }

    pub fn mul(self, scalar: &BigUint) -> Result<Self> {
        let mut result = Self::identity();
        let mut base = self;
        for bit in 0..scalar.bits() {
            if scalar.bit(bit) {
                result = result.add(base)?;
            }
            base = base.add(base)?;
        }
        Ok(result)
    }

    pub fn increment(self, amount: u64, blinding: Scalar) -> Result<Self> {
        self.add(BASE.mul(&amount.into())?)?
            .add(BLINDING_BASE.mul(&bigint(blinding))?)
    }
}

pub struct DeltaCipher {
    pub public: Point,
    pub encrypted: Scalar,
    pub scalar: Scalar,
    pub reduction: Scalar,
    pub shared_carry: Scalar,
    pub encrypted_carry: Scalar,
}

pub fn encrypt_delta(scan: Point, delta: Scalar, rng: &mut impl RngCore) -> Result<DeltaCipher> {
    let scalar = sample(rng, &SUBORDER)?;
    let scalar_value = bigint(scalar);
    let public = BASE.mul(&scalar_value)?;
    let shared_x = bigint(scan.mul(&scalar_value)?.x);
    let reduction = &shared_x % &*SUBORDER;
    let sum = &reduction + bigint(delta);
    let field = |value: BigUint| reduce(&value.to_bytes_be());
    Ok(DeltaCipher {
        public,
        scalar,
        encrypted: field(&sum % &*SUBORDER),
        reduction: field(reduction),
        shared_carry: field(&shared_x / &*SUBORDER),
        encrypted_carry: field(sum / &*SUBORDER),
    })
}
