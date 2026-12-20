import { createHash } from "node:crypto";
import { PublicKey, type AccountInfo } from "@solana/web3.js";

const TCAP = new PublicKey("tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF");
const FIELD_MODULUS = Buffer.from("30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001", "hex");
const FUNDING_ROOT_BYTES = 10306;
const HISTORY_START = 1085;
const HISTORY_ENTRY_BYTES = 72;
const HISTORY_CAPACITY = 128;
const HISTORY_CURSOR = HISTORY_START + HISTORY_ENTRY_BYTES * HISTORY_CAPACITY;

function canonicalField(value: Buffer, nonzero = false): boolean {
  return value.length === 32 && value.compare(FIELD_MODULUS) < 0
    && (!nonzero || value.some(byte => byte !== 0));
}

/** Validate the global funded root and its authenticated, bounded history. */
export function assertFundingRoot(account: AccountInfo<Buffer> | null, address: PublicKey, expectedRoot: string,
  expectedCount?: string, allowEmpty = false): void {
  const invalid = () => { throw new Error("TCAP_FUNDING_ROOT_INVALID"); };
  if (!/^[a-f0-9]{64}$/.test(expectedRoot)) invalid();
  const selected = Buffer.from(expectedRoot, "hex");
  if (!canonicalField(selected, true)) invalid();
  const [key,bump] = PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1")],TCAP);
  const d = account?.data;
  if (!account?.owner.equals(TCAP) || !address.equals(key) || !d || d.length !== FUNDING_ROOT_BYTES
      || !d.subarray(0,8).equals(createHash("sha256").update("account:TcapFundingMerkleRootV1").digest().subarray(0,8))
      || d.readUInt16LE(8) !== 3 || d.readUInt16LE(10) !== 1 || d[12] !== bump
      || !canonicalField(d.subarray(13,45),true) || d.readBigUInt64LE(45) > 1n<<32n
      || d.readUInt32LE(53) !== 32 || d.readUInt32LE(1081) !== HISTORY_CAPACITY) invalid();
  const data = d!;
  for (let i = 0; i < 32; i++) if (!canonicalField(data.subarray(57+i*32,89+i*32))) invalid();
  const count = data.readBigUInt64LE(45), cursor = data.readUInt16LE(HISTORY_CURSOR);
  const size = data.readUInt16LE(HISTORY_CURSOR+2), legacyTail = data[HISTORY_CURSOR+4];
  if (size > HISTORY_CAPACITY || BigInt(size) > count || cursor >= HISTORY_CAPACITY
      || (size < HISTORY_CAPACITY && cursor !== size) || (count === 0n ? size !== 0 || cursor !== 0 : size === 0)
      || legacyTail > 1) invalid();
  const roots: { root: Buffer; count: bigint }[] = [];
  let previousCount = 0n;
  for (let i = 0; i < HISTORY_CAPACITY; i++) {
    const active = i < size;
    const index = size === HISTORY_CAPACITY ? (cursor+i)%HISTORY_CAPACITY : i;
    const offset = HISTORY_START+index*HISTORY_ENTRY_BYTES;
    const root = data.subarray(offset,offset+32), noteCount = data.readBigUInt64LE(offset+32);
    const leaf = data.subarray(offset+40,offset+72);
    if (!active) {
      if (noteCount !== 0n || root.some(byte => byte !== 0) || leaf.some(byte => byte !== 0)) invalid();
      continue;
    }
    if (!canonicalField(root,true) || noteCount !== count-BigInt(size)+BigInt(i)+1n
        || !canonicalField(leaf) || (legacyTail === 0 && !leaf.some(byte => byte !== 0))) invalid();
    previousCount = noteCount;
    roots.push({ root, count: noteCount });
  }
  if (size && (previousCount !== count || !roots.at(-1)!.root.equals(data.subarray(13,45)))) invalid();
  if (expectedCount !== undefined && (!/^\d+$/.test(expectedCount) || count !== BigInt(expectedCount))) {
    throw new Error("TCAP_FUNDING_ROOT_CHANGED_BEFORE_SETTLEMENT");
  }
  if (count === 0n) {
    if (!allowEmpty || expectedCount === undefined || !data.subarray(13,45).equals(selected)) {
      throw new Error("TCAP_FUNDING_ROOT_CHANGED_BEFORE_SETTLEMENT");
    }
  } else if (!roots.some(candidate => candidate.root.equals(selected)
      && (expectedCount === undefined || candidate.count === BigInt(expectedCount)))) {
    throw new Error("TCAP_FUNDING_ROOT_CHANGED_BEFORE_SETTLEMENT");
  }
}
