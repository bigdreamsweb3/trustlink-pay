import { createHash } from "node:crypto";

const baseModulus = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const scalarModulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const EXIT_PUBLIC_FIELDS = [
  "oldGlobalRoot", "newGlobalRoot", "tipRouteRoot", "rootSequence", "deploymentCommitment",
  "assetId", "validAfterSlot", "expiresAtSlot", "publicAmount", "destinationCommitment",
  "amountCommitment", "authorizationCommitment", "actionCommitment", "nullifier", "memoCommitment",
  "successorPortfolioRoot", "successorBalanceX", "successorBalanceY", "encryptedBlindingDelta",
  "deltaEphemeralPublicX", "deltaEphemeralPublicY",
];
export const EXIT_PUBLIC_INPUTS = EXIT_PUBLIC_FIELDS.length;

function field(value, modulus = baseModulus) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,76})$/.test(value) || BigInt(value) >= modulus) {
    throw new Error("NONCANONICAL_PROVER_FIELD");
  }
  return Buffer.from(BigInt(value).toString(16).padStart(64, "0"), "hex");
}

function g1(point, negate = false) {
  if (!Array.isArray(point) || point.length !== 3 || point[2] !== "1") throw new Error("INVALID_GROTH16_G1");
  const x = field(point[0]);
  const y = field(point[1]);
  return Buffer.concat([x, negate ? field(((baseModulus - BigInt(point[1])) % baseModulus).toString()) : y]);
}

function g2(point) {
  if (!Array.isArray(point) || point.length !== 3 || !point.every(row => Array.isArray(row) && row.length === 2)
      || point[2][0] !== "1" || point[2][1] !== "0") throw new Error("INVALID_GROTH16_G2");
  return Buffer.concat([field(point[0][1]), field(point[0][0]), field(point[1][1]), field(point[1][0])]);
}

export { g1 as encodeGroth16G1, g2 as encodeGroth16G2 };

export function encodeExitVerifyingKey(key) {
  if (key?.protocol !== "groth16" || key.curve !== "bn128" || key.nPublic !== EXIT_PUBLIC_INPUTS
      || !Array.isArray(key.IC) || key.IC.length !== EXIT_PUBLIC_INPUTS + 1) throw new Error("EXIT_VERIFIER_ABI_MISMATCH");
  const alphaG1 = g1(key.vk_alpha_1);
  const betaG2 = g2(key.vk_beta_2);
  const gammaG2 = g2(key.vk_gamma_2);
  const deltaG2 = g2(key.vk_delta_2);
  const ic = key.IC.map(point => g1(point));
  return { alphaG1, betaG2, gammaG2, deltaG2, ic, bytes: Buffer.concat([alphaG1, betaG2, gammaG2, deltaG2, ...ic]) };
}

export function exitCircuitCommitment(mainBytes, primitivesBytes) {
  return createHash("sha256").update("TSN_GPRU_HIDDEN_HEAD_TIN_EXIT_V1\0").update(mainBytes).update(primitivesBytes).digest("hex");
}

export function exitVerifyingKeyCommitment(bytes) {
  return createHash("sha256").update("GPRU_TIN_EXIT_VERIFYING_KEY_V1\0").update(bytes).digest("hex");
}

export function encodeExitProof(proof, signals) {
  if (proof?.protocol !== "groth16" || proof.curve !== "bn128" || !Array.isArray(signals) || signals.length !== EXIT_PUBLIC_INPUTS) {
    throw new Error("EXIT_PROOF_ABI_MISMATCH");
  }
  return {
    publicInputs: signals.map(value => field(value, scalarModulus).toString("hex")),
    proofA: g1(proof.pi_a, true).toString("hex"),
    proofB: g2(proof.pi_b).toString("hex"),
    proofC: g1(proof.pi_c).toString("hex"),
  };
}

export function decodeExitProof(input) {
  if (!Array.isArray(input?.publicInputs) || input.publicInputs.length !== EXIT_PUBLIC_INPUTS) {
    throw new Error("EXIT_PROOF_ABI_MISMATCH");
  }
  function limbs(value, length, modulus = baseModulus) {
    if (typeof value !== "string" || value.length !== length * 64 || !/^[0-9a-f]+$/.test(value)) {
      throw new Error("INVALID_GROTH16_ENCODING");
    }
    return value.match(/.{64}/g).map(hex => {
      const coordinate = BigInt("0x" + hex);
      if (coordinate >= modulus) throw new Error("NONCANONICAL_PROVER_FIELD");
      return coordinate.toString();
    });
  }
  const a = limbs(input.proofA, 2), b = limbs(input.proofB, 4), c = limbs(input.proofC, 2);
  return {
    proof: { protocol: "groth16", curve: "bn128",
      pi_a: [a[0], ((baseModulus - BigInt(a[1])) % baseModulus).toString(), "1"],
      pi_b: [[b[1], b[0]], [b[3], b[2]], ["1", "0"]], pi_c: [...c, "1"] },
    publicSignals: input.publicInputs.map(value => limbs(value, 1, scalarModulus)[0]),
  };
}
