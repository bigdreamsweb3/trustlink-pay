import { poseidon10 } from "poseidon-lite/poseidon10";
import { isValidBabyJubPointV1, type BabyJubPointV1 } from "./gpru/babyjub-delta-cipher.js";
import {
  deriveFundedLeafV1, deriveFundingNoteCommitmentV1, GPRU_FUNDING_FIELD_MODULUS,
} from "./gpru/funding-note.js";
import { digestCheckpointMemos, type ChannelMemoRecord } from "./private-channel.js";

// ASCII TSN_PC_CHECKPOINT_FUND_V1 in the checkpoint funding relation.
const FUNDING_BINDING_DOMAIN = 529319206427537383461876509159875219050191567139683054868017n;
const MAX_FIELD = GPRU_FUNDING_FIELD_MODULUS - 1n;
const MAX_U32 = 0xffff_ffffn;
const MAX_U64 = 0xffff_ffff_ffff_ffffn;

export type ChannelFundingNoteParams = {
  scope: bigint;
  asset: bigint;
  recipientPosition: bigint;
  recipientKey: BabyJubPointV1;
  memos: ChannelMemoRecord["memos"];
  amount: bigint;
  fundingSecret: bigint;
  salt: bigint;
};

function requireRange(label: string, value: bigint, minimum: bigint, maximum: bigint): void {
  if (typeof value !== "bigint" || value < minimum || value > maximum) {
    throw new RangeError(`${label} is outside its canonical range`);
  }
}

function fieldHex(value: bigint): string {
  return value.toString(16).padStart(64, "0");
}

/** Derives public commitments from an already authorized private recipient binding and a base-unit amount. */
export function deriveChannelFundingNote({
  scope, asset, recipientPosition, recipientKey, memos, amount, fundingSecret, salt,
}: ChannelFundingNoteParams): { noteCommitment: bigint; fundedLeaf: bigint } {
  requireRange("Channel scope", scope, 1n, MAX_FIELD);
  requireRange("Asset", asset, 1n, MAX_U32);
  requireRange("Recipient position", recipientPosition, 0n, MAX_U32);
  requireRange("Funding amount", amount, 1n, MAX_U64);
  requireRange("Funding secret", fundingSecret, 1n, MAX_FIELD);
  requireRange("Funding salt", salt, 1n, MAX_FIELD);
  const memoDigest = digestCheckpointMemos(memos);
  if (!isValidBabyJubPointV1(recipientKey)) {
    throw new Error("Recipient key must be a nonidentity BabyJubjub subgroup point");
  }

  const binding = poseidon10([
    FUNDING_BINDING_DOMAIN, scope, asset, recipientPosition, recipientKey.x, recipientKey.y,
    amount, ...memoDigest, salt,
  ]);
  const commitment = deriveFundingNoteCommitmentV1(fieldHex(fundingSecret), fieldHex(binding));
  return {
    noteCommitment: BigInt(`0x${commitment}`),
    fundedLeaf: BigInt(`0x${deriveFundedLeafV1(commitment, Number(asset), amount)}`),
  };
}
