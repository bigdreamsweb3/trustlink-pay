import { sha256 } from "@noble/hashes/sha2";
import { utf8ToBytes } from "@noble/hashes/utils";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { Buffer } from "buffer";
import { poseidon6 } from "poseidon-lite/poseidon6";
import { poseidon7 } from "poseidon-lite/poseidon7";
import { GPRU_FUNDING_FIELD_MODULUS } from "./gpru/funding-note.js";
import { GPRU_PROGRAM_ID, GPRU_TCAP_PROGRAM_ID } from "./tcap-gpru-credit.js";

/** Ordered public signals of the experimental channel checkpoint circuit. */
export const CHECKPOINT_PUBLIC_FIELDS = Object.freeze([
  "scope", "asset", "previousRoot", "nextRoot", "firstSequence", "receiptDigest",
  "fundingRoot", "fundingCount", "withdrawalAmount", "destinationHigh", "destinationLow",
] as const);

export const SLOT_MEMO_LENGTH = 128;
const MAX_U64 = (1n << 64n) - 1n;
const MAX_U32 = (1n << 32n) - 1n;
const MAX_SEQUENCE = MAX_U64 - 2n;
const LIMB_LIMIT = 1n << 128n;
const SLOT_DOMAIN = toScalar(utf8ToBytes("TSN_PC_CHECKPOINT_SLOT_V1"));
const BATCH_DOMAIN = toScalar(utf8ToBytes("TSN_PC_CHECKPOINT_BATCH_V1"));

export type ChannelAddresses = {
  mint: PublicKey;
  instance: Buffer;
  config: PublicKey;
  assetEntry: PublicKey;
  channel: PublicKey;
  fundingRoot: PublicKey;
  vault: PublicKey;
  scope: Buffer;
};

/** Solana Groth16 wire points and canonical scalar values in checkpoint order. */
export type ChannelCheckpointProof = {
  a: Uint8Array;
  b: Uint8Array;
  c: Uint8Array;
  publicInputs: readonly bigint[];
};

export type ChannelVerifierKey = {
  alpha: Uint8Array;
  beta: Uint8Array;
  gamma: Uint8Array;
  delta: Uint8Array;
  ic: readonly Uint8Array[];
};

export type ChannelVerifierSetupParams = {
  authority: PublicKey;
  motherEscrow: PublicKey;
  circuitCommitment: Uint8Array;
  key: ChannelVerifierKey;
};

export type ChannelMemoRecord = {
  intentCommitment: bigint;
  memos: readonly [Uint8Array, Uint8Array];
};

export type ChannelReceiptBatch = {
  scope: bigint;
  asset: bigint;
  firstSequence: bigint;
  records: readonly [ChannelMemoRecord, ChannelMemoRecord];
};

export type ChannelMemosParams = Omit<ChannelReceiptBatch, "scope"> & {
  publisher: PublicKey;
  route: ChannelAddresses;
};

function hash(...parts: readonly (string | Uint8Array)[]): Buffer {
  const digest = sha256.create();
  for (const part of parts) digest.update(typeof part === "string" ? utf8ToBytes(part) : part);
  return Buffer.from(digest.digest());
}

function toScalar(bytes: Uint8Array): bigint {
  return BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
}

function fixedBytes(value: Uint8Array, length: number, label: string): Buffer {
  if (!(value instanceof Uint8Array) || value.byteLength !== length) {
    throw new Error(`${label} must contain exactly ${length} bytes`);
  }
  return Buffer.from(value);
}

function nonzeroHash(value: Uint8Array, label: string): Buffer {
  const bytes = fixedBytes(value, 32, label);
  if (bytes.equals(Buffer.alloc(32))) throw new Error(`${label} must be nonzero`);
  return bytes;
}

function requireInteger(label: string, value: bigint, minimum: bigint, maximum: bigint): void {
  if (typeof value !== "bigint" || value < minimum || value > maximum) {
    throw new RangeError(`${label} is outside its canonical range`);
  }
}

function scalar(value: bigint, label: string, allowZero = false): Buffer {
  if (typeof value !== "bigint" || value < (allowZero ? 0n : 1n) || value >= GPRU_FUNDING_FIELD_MODULUS) {
    throw new Error(`${label} must be a canonical BN254 scalar`);
  }
  return Buffer.from(value.toString(16).padStart(64, "0"), "hex");
}

function u64(value: bigint, label: string, minimum = 0n, maximum = MAX_U64): Buffer {
  if (typeof value !== "bigint" || value < minimum || value > maximum) {
    throw new RangeError(`${label} is outside its supported u64 range`);
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}

function pda(program: PublicKey, seed: string, ...parts: Uint8Array[]): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), ...parts], program)[0];
}

function tokenAccount(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID);
}

function meta(pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta {
  return { pubkey, isWritable, isSigner };
}

function instruction(programId: PublicKey, name: string, keys: AccountMeta[], ...args: Uint8Array[]): TransactionInstruction {
  const discriminator = hash(`global:${name}`).subarray(0, 8);
  return new TransactionInstruction({ programId, keys, data: Buffer.concat([discriminator, ...args]) });
}

export function digestCheckpointMemos(memos: ChannelMemoRecord["memos"]): [bigint, bigint] {
  if (!Array.isArray(memos) || memos.length !== 2) throw new Error("Expected two ordered checkpoint Memos");
  const [first, second] = memos.map(memo => fixedBytes(memo, SLOT_MEMO_LENGTH, "Checkpoint Memo"));
  const digest = hash("TSN_PC_SLOT_MEMOS_V1\0", first, second);
  return [toScalar(digest.subarray(0, 16)), toScalar(digest.subarray(16))];
}

export function digestCheckpointReceipts({ scope, asset, firstSequence, records }: ChannelReceiptBatch): bigint {
  requireInteger("Channel scope", scope, 1n, GPRU_FUNDING_FIELD_MODULUS - 1n);
  requireInteger("Asset", asset, 1n, MAX_U32);
  requireInteger("First sequence", firstSequence, 0n, MAX_SEQUENCE);
  if (!Array.isArray(records) || records.length !== 2) throw new Error("Expected two ordered checkpoint slots");

  const receipts = records.map(({ intentCommitment, memos }, index) => {
    requireInteger("Intent commitment", intentCommitment, 0n, GPRU_FUNDING_FIELD_MODULUS - 1n);
    return poseidon7([SLOT_DOMAIN, scope, asset, firstSequence + BigInt(index), intentCommitment, ...digestCheckpointMemos(memos)]);
  });
  return poseidon6([BATCH_DOMAIN, scope, asset, firstSequence, ...receipts]);
}

export function deriveChannelVerifierAddress(keyCommitment: Uint8Array): PublicKey {
  return pda(GPRU_PROGRAM_ID, "gpru:channel-vk:v1", nonzeroHash(keyCommitment, "Verifier key commitment"));
}

/** Canonical TCAP addresses and scope for a single classic SPL asset and channel instance. */
export function deriveChannelAddresses(mint: PublicKey, channelId: Uint8Array): ChannelAddresses {
  const tcap = GPRU_TCAP_PROGRAM_ID;
  const instance = nonzeroHash(channelId, "Channel instance");
  const config = pda(tcap, "tcap:global-config:v1");
  const registry = pda(tcap, "tcap:asset-registry:v1");
  const assetEntry = pda(tcap, "tcap:asset-entry:v1", registry.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer());
  const channel = pda(tcap, "tcap:channel:v1", assetEntry.toBuffer(), instance);
  const fundingRoot = pda(tcap, "tcap:channel-funding:v1", channel.toBuffer());
  const scope = hash("TSN_PC_SCOPE_V1\0", tcap.toBuffer(), channel.toBuffer());
  scope[0] &= 0x1f;
  return { mint, instance, config, assetEntry, channel, fundingRoot, vault: tokenAccount(mint, channel), scope };
}

/** Unsigned instructions for Mother-authorized verifier enrollment. */
export function buildChannelVerifierSetup({ authority, motherEscrow, circuitCommitment, key }: ChannelVerifierSetupParams) {
  const circuit = nonzeroHash(circuitCommitment, "Circuit commitment");
  const header = [
    fixedBytes(key.alpha, 64, "Alpha"), fixedBytes(key.beta, 128, "Beta"),
    fixedBytes(key.gamma, 128, "Gamma"), fixedBytes(key.delta, 128, "Delta"),
  ];
  if (!Array.isArray(key.ic) || key.ic.length !== CHECKPOINT_PUBLIC_FIELDS.length + 1) {
    throw new Error("Expected 12 Groth16 IC points");
  }
  const points = key.ic.map(point => fixedBytes(point, 64, "IC point"));
  const keyCommitment = hash("TSN_PC_VERIFYING_KEY_V1\0", circuit, ...header, ...points);
  const verifier = deriveChannelVerifierAddress(keyCommitment);
  const initialize = instruction(GPRU_PROGRAM_ID, "initialize_channel_verifier_v1", [
    meta(authority, true, true), meta(motherEscrow), meta(verifier, true), meta(SystemProgram.programId),
  ], circuit, keyCommitment, ...header);
  const configure = [meta(authority, false, true), meta(motherEscrow), meta(verifier, true)];
  const writes: TransactionInstruction[] = [];
  for (let index = 0; index < points.length; index += 4) {
    const group = points.slice(index, index + 4);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(group.length);
    writes.push(instruction(GPRU_PROGRAM_ID, "write_channel_verifier_ic_v1", configure,
      Buffer.from([index]), length, ...group));
  }
  return { verifier, keyCommitment, initialize, writes, enable: instruction(GPRU_PROGRAM_ID, "enable_channel_verifier_v1", configure) };
}

export function buildChannelInitialization({ governance, route, circuitCommitment, keyCommitment }: {
  governance: PublicKey;
  route: ChannelAddresses;
  circuitCommitment: Uint8Array;
  keyCommitment: Uint8Array;
}): TransactionInstruction {
  return instruction(GPRU_TCAP_PROGRAM_ID, "initialize_private_channel_v1", [
    meta(governance, true, true), meta(route.config), meta(route.assetEntry), meta(route.channel, true),
    meta(route.fundingRoot, true), meta(route.vault, true), meta(route.mint), meta(TOKEN_PROGRAM_ID),
    meta(ASSOCIATED_TOKEN_PROGRAM_ID), meta(SystemProgram.programId), meta(deriveChannelVerifierAddress(keyCommitment)),
  ], route.instance, nonzeroHash(circuitCommitment, "Circuit commitment"), keyCommitment);
}

/** Builds one unsigned asset deposit with an already committed funding note. */
export function buildChannelDeposit({ depositor, route, amount, noteCommitment, source }: {
  depositor: PublicKey;
  route: ChannelAddresses;
  amount: bigint;
  noteCommitment: bigint;
  source?: PublicKey;
}): TransactionInstruction {
  return instruction(GPRU_TCAP_PROGRAM_ID, "fund_private_channel_v1", [
    meta(depositor, false, true), meta(route.config), meta(route.assetEntry), meta(route.channel, true),
    meta(route.fundingRoot, true), meta(source ?? tokenAccount(route.mint, depositor), true),
    meta(route.vault, true), meta(route.mint), meta(TOKEN_PROGRAM_ID),
  ], u64(amount, "Deposit amount", 1n), scalar(noteCommitment, "Funding note commitment"));
}

function publicationAddress(route: ChannelAddresses, digest: Uint8Array, publisher: PublicKey): PublicKey {
  return pda(GPRU_TCAP_PROGRAM_ID, "tcap:channel-memos:v1", route.channel.toBuffer(), digest, publisher.toBuffer());
}

export function buildChannelMemos({ publisher, route, asset, firstSequence, records }: ChannelMemosParams) {
  const digest = digestCheckpointReceipts({ scope: toScalar(route.scope), asset, firstSequence, records });
  const receiptDigest = scalar(digest, "Receipt digest");
  const publication = publicationAddress(route, receiptDigest, publisher);
  return {
    digest, publication,
    instruction: instruction(GPRU_TCAP_PROGRAM_ID, "publish_private_channel_memos_v1", [
      meta(publisher, true, true), meta(route.channel), meta(route.assetEntry),
      meta(publication, true), meta(SystemProgram.programId),
    ], u64(firstSequence, "Checkpoint sequence", 0n, MAX_SEQUENCE), receiptDigest,
    ...records.map(record => scalar(record.intentCommitment, "Intent commitment", true)),
    ...records.flatMap(record => record.memos)),
  };
}

export function buildCloseChannelMemos({ publisher, route, digest }: {
  publisher: PublicKey;
  route: ChannelAddresses;
  digest: bigint;
}): TransactionInstruction {
  const publication = publicationAddress(route, scalar(digest, "Receipt digest"), publisher);
  return instruction(GPRU_TCAP_PROGRAM_ID, "close_private_channel_memos_v1", [meta(publisher, true, true), meta(publication, true)]);
}

/** Encodes the exact TCAP instruction for a supplied checkpoint proof and publication. */
export function buildChannelCheckpoint({ route, asset, publisher, keyCommitment, proof }: {
  route: ChannelAddresses;
  asset: bigint;
  publisher: PublicKey;
  keyCommitment: Uint8Array;
  proof: ChannelCheckpointProof;
}): TransactionInstruction {
  if (proof.publicInputs.length !== CHECKPOINT_PUBLIC_FIELDS.length) {
    throw new Error("Expected 11 checkpoint proof public inputs");
  }
  const fields = Object.fromEntries(CHECKPOINT_PUBLIC_FIELDS.map((name, index) => [name, proof.publicInputs[index]])) as
    Record<(typeof CHECKPOINT_PUBLIC_FIELDS)[number], bigint>;
  if (fields.scope !== toScalar(route.scope) || fields.asset !== asset || asset < 1n || asset > MAX_U32) {
    throw new Error("Checkpoint proof scope or asset does not match the channel");
  }
  if (fields.previousRoot === fields.nextRoot) throw new Error("Checkpoint must advance the root");
  const high = scalar(fields.destinationHigh, "Destination high", true);
  const low = scalar(fields.destinationLow, "Destination low", true);
  if (fields.destinationHigh >= LIMB_LIMIT || fields.destinationLow >= LIMB_LIMIT) {
    throw new Error("Destination limbs must be 128-bit values");
  }
  const destination = new PublicKey(Buffer.concat([high.subarray(16), low.subarray(16)]));
  const hasPayout = fields.withdrawalAmount !== 0n;
  if (hasPayout === destination.equals(PublicKey.default) || (hasPayout && destination.equals(route.vault))) {
    throw new Error("Withdrawal amount and destination do not agree");
  }
  const receiptDigest = scalar(fields.receiptDigest, "Receipt digest");
  return instruction(GPRU_TCAP_PROGRAM_ID, "apply_private_channel_checkpoint_v1", [
    meta(route.config), meta(route.assetEntry), meta(route.channel, true), meta(route.fundingRoot),
    meta(publicationAddress(route, receiptDigest, publisher), true), meta(publisher, true),
    meta(GPRU_PROGRAM_ID), meta(deriveChannelVerifierAddress(keyCommitment)), meta(route.vault, true), meta(route.mint), meta(TOKEN_PROGRAM_ID),
    // Anchor uses the executing program ID as the absent optional account.
    meta(hasPayout ? destination : GPRU_TCAP_PROGRAM_ID, hasPayout),
  ], scalar(fields.previousRoot, "Previous root"), scalar(fields.nextRoot, "Next root"),
  u64(fields.firstSequence, "Checkpoint sequence", 0n, MAX_SEQUENCE),
  scalar(fields.fundingRoot, "Funding root"), u64(fields.fundingCount, "Funding count", 1n, 1n << 32n),
  u64(fields.withdrawalAmount, "Withdrawal amount"), fixedBytes(proof.a, 64, "Proof A"),
  fixedBytes(proof.b, 128, "Proof B"), fixedBytes(proof.c, 64, "Proof C"));
}
