import { r as scalarField } from "@zk-kit/baby-jubjub";
import { createHash } from "node:crypto";
import { poseidon6, poseidon7 } from "poseidon-lite";

const receiptDomain = 135505716845449570546222831112641283126167103698443663772177969n;
const batchDomain = 2067653150107567909946027086069355516450370380739693729329n;

function requireInteger(label, value, minimum, maximum) {
  if (typeof value !== "bigint" || value < minimum || value > maximum) {
    throw new RangeError(label + " is outside its canonical range");
  }
}

function digestLimbs(digest) {
  return [digest.subarray(0, 16), digest.subarray(16)].map(
    limb => BigInt("0x" + limb.toString("hex")),
  );
}

export function digestMemos(memos) {
  if (!Array.isArray(memos) || memos.length !== 2) {
    throw new Error("Expected two ordered Memo byte strings per transfer");
  }
  const hash = createHash("sha256").update("TSN_PC_MEMOS_V1\0", "ascii");
  for (const memo of memos) {
    if (!(memo instanceof Uint8Array) || memo.byteLength === 0 || memo.byteLength > 0xffffffff) {
      throw new Error("Each Memo must be a nonempty byte string");
    }
    const length = Buffer.alloc(4);
    length.writeUInt32BE(memo.byteLength);
    hash.update(length).update(memo);
  }
  return digestLimbs(hash.digest());
}

export function digestBurnMemo(memo) {
  if (!(memo instanceof Uint8Array) || memo.byteLength === 0 || memo.byteLength > 0xffffffff) {
    throw new Error("Burn Memo must be a nonempty byte string");
  }
  return digestLimbs(createHash("sha256").update("TSN_PC_BURN_MEMO_V1\0", "ascii").update(memo).digest());
}

// This uses only the data a receipt publisher can expose on Solana.
// The opaque intent commitment is bound to the private signature in the circuit.
export function digestPublishedBatch({ scope, asset, firstSequence, records }) {
  requireInteger("Channel scope", scope, 1n, scalarField - 1n);
  requireInteger("Asset", asset, 1n, (1n << 32n) - 1n);
  requireInteger("First sequence", firstSequence, 0n, (1n << 64n) - 2n);
  if (!Array.isArray(records) || records.length !== 2) {
    throw new Error("Expected two ordered transfer receipts");
  }
  const receipts = records.map(({ intentCommitment, memos }, index) => {
    requireInteger("Intent commitment", intentCommitment, 0n, scalarField - 1n);
    return poseidon7([
      receiptDomain, scope, asset, firstSequence + BigInt(index),
      intentCommitment, ...digestMemos(memos),
    ]);
  });
  return poseidon6([batchDomain, scope, asset, firstSequence, ...receipts]);
}
