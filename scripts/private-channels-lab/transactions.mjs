import {
  encodeGroth16G1, encodeGroth16G2,
} from "../../tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/tools/proof-format.mjs";
import { GPRU_FUNDING_FIELD_MODULUS } from "../../tsn-protocol/sdks/tsn-sdk/dist/gpru/funding-note.js";
import { CHECKPOINT_PUBLIC_FIELDS } from "../../tsn-protocol/sdks/tsn-sdk/dist/private-channel.js";

export {
  buildChannelCheckpoint, buildChannelDeposit, buildChannelInitialization, buildChannelVerifierSetup,
  buildChannelMemos, buildCloseChannelMemos, deriveChannelAddresses,
} from "../../tsn-protocol/sdks/tsn-sdk/dist/private-channel.js";

export function encodeChannelVerifierKey(key) {
  if (key?.protocol !== "groth16" || key.curve !== "bn128" ||
      key.nPublic !== CHECKPOINT_PUBLIC_FIELDS.length ||
      !Array.isArray(key.IC) || key.IC.length !== CHECKPOINT_PUBLIC_FIELDS.length + 1) {
    throw new Error("Channel verifying key does not match the checkpoint proof ABI");
  }
  return {
    alpha: encodeGroth16G1(key.vk_alpha_1), beta: encodeGroth16G2(key.vk_beta_2),
    gamma: encodeGroth16G2(key.vk_gamma_2), delta: encodeGroth16G2(key.vk_delta_2),
    ic: key.IC.map(point => encodeGroth16G1(point)),
  };
}

export function encodeChannelProof(proof, signals) {
  if (proof?.protocol !== "groth16" || proof.curve !== "bn128" ||
      !Array.isArray(signals) || signals.length !== CHECKPOINT_PUBLIC_FIELDS.length) {
    throw new Error("Channel proof does not match the checkpoint proof ABI");
  }
  const publicInputs = signals.map((value, index) => {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,76})$/.test(value)) {
      throw new Error("Checkpoint public inputs must be canonical decimals");
    }
    const field = BigInt(value);
    if (field >= GPRU_FUNDING_FIELD_MODULUS) {
      throw new Error(CHECKPOINT_PUBLIC_FIELDS[index] + " must be a canonical BN254 scalar");
    }
    return field;
  });
  return {
    a: encodeGroth16G1(proof.pi_a, true), b: encodeGroth16G2(proof.pi_b),
    c: encodeGroth16G1(proof.pi_c), publicInputs,
  };
}
