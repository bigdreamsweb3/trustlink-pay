import { createHash } from "node:crypto";
import { r as scalarField } from "@zk-kit/baby-jubjub";
import { poseidon3, poseidon4, poseidon5, poseidon6, poseidon7, poseidon10, poseidon15 } from "poseidon-lite";
import { asciiScalar } from "./fixtures.mjs";

export const CHECKPOINT_ACTION = Object.freeze({ idle: 0n, mint: 1n, transfer: 2n, burn: 3n });
export const CHECKPOINT_PUBLIC_FIELDS = Object.freeze([
  "scope", "asset", "previousRoot", "nextRoot", "firstSequence", "receiptDigest",
  "fundingRoot", "fundingCount", "withdrawalAmount", "destinationHigh", "destinationLow",
]);
export const SLOT_MEMO_LENGTH = 128;

const domains = {
  slot: asciiScalar("TSN_PC_CHECKPOINT_SLOT_V1"),
  batch: asciiScalar("TSN_PC_CHECKPOINT_BATCH_V1"),
  state: asciiScalar("TSN_PC_CUSTODY_STATE_V1"),
  intent: asciiScalar("TSN_PC_CHECKPOINT_INTENT_V1"),
  mintBinding: asciiScalar("TSN_PC_CHECKPOINT_FUND_V1"),
  fundingNote: asciiScalar("TSN_FUNDING_NOTE_V1"),
  fundedLeaf: asciiScalar("TSN_FUNDED_LEAF_V1"),
};

function requireInteger(label, value, minimum, maximum) {
  if (typeof value !== "bigint" || value < minimum || value > maximum) {
    throw new RangeError(label + " is outside its canonical range");
  }
}

export function splitCheckpointBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) throw new Error("Expected exactly 32 bytes");
  const buffer = Buffer.from(bytes);
  return [buffer.subarray(0, 16), buffer.subarray(16)].map(limb => BigInt("0x" + limb.toString("hex")));
}

export function digestCheckpointMemos(memos) {
  if (!Array.isArray(memos) || memos.length !== 2) throw new Error("Expected two ordered checkpoint Memos");
  const hash = createHash("sha256").update("TSN_PC_SLOT_MEMOS_V1\0", "ascii");
  for (const memo of memos) {
    if (!(memo instanceof Uint8Array) || memo.byteLength !== SLOT_MEMO_LENGTH) {
      throw new Error("Each checkpoint Memo must have exactly 128 bytes");
    }
    hash.update(memo);
  }
  return splitCheckpointBytes(hash.digest());
}

export function digestCheckpointReceipts({ scope, asset, firstSequence, records }) {
  requireInteger("Channel scope", scope, 1n, scalarField - 1n);
  requireInteger("Asset", asset, 1n, (1n << 32n) - 1n);
  requireInteger("First sequence", firstSequence, 0n, (1n << 64n) - 3n);
  if (!Array.isArray(records) || records.length !== 2) throw new Error("Expected two ordered checkpoint slots");

  const receipts = records.map(({ intentCommitment, memos }, index) => {
    requireInteger("Intent commitment", intentCommitment, 0n, scalarField - 1n);
    return poseidon7([
      domains.slot, scope, asset, firstSequence + BigInt(index), intentCommitment, ...digestCheckpointMemos(memos),
    ]);
  });
  return poseidon6([domains.batch, scope, asset, firstSequence, ...receipts]);
}

export function checkpointRoot(scope, asset, balanceRoot, spentRoot) {
  return poseidon5([domains.state, scope, asset, balanceRoot, spentRoot]);
}

export function checkpointIntent({ scope, asset, action, sender, recipient, amount, destination, memoDigest, salt }) {
  return poseidon15([
    domains.intent, scope, asset, action, sender?.position ?? 0n, sender?.nonce ?? 0n,
    recipient?.position ?? 0n, ...(recipient?.key ?? [0n, 0n]), amount, ...destination, ...memoDigest, salt,
  ]);
}

export function checkpointFundingNote({ scope, asset, recipient, amount, memoDigest, salt, fundingSecret }) {
  const blinding = poseidon10([
    domains.mintBinding, scope, asset, recipient.position, ...recipient.key, amount, ...memoDigest, salt,
  ]);
  return poseidon3([domains.fundingNote, fundingSecret, blinding]);
}

export function checkpointFundingLeaf(note, asset, amount) {
  return poseidon4([domains.fundedLeaf, note, asset, amount]);
}
