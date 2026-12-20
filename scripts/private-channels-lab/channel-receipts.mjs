import { PACKET_DATA_SIZE, PublicKey, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const V1_PREFIX = 0x81;
const V1_WIRE_LIMIT = 4096;
const V1_HEADER_SIZE = 42;
const SIGNATURE_SIZE = 64;

function validBlockhash(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}

function decodeWire(wire) {
  if (typeof wire !== "string" || wire.length === 0 || wire.length > Math.ceil(V1_WIRE_LIMIT / 3) * 4) {
    throw new Error("Invalid channel transaction encoding");
  }
  const bytes = Buffer.from(wire, "base64");
  const limit = bytes[0] === V1_PREFIX ? V1_WIRE_LIMIT : PACKET_DATA_SIZE;
  if (bytes.length === 0 || bytes.length > limit || bytes.toString("base64") !== wire) {
    throw new Error("Invalid channel transaction encoding");
  }
  return bytes;
}

function expectedSignature(bytes) {
  let transaction;
  try {
    transaction = VersionedTransaction.deserialize(bytes);
    if (!Buffer.from(transaction.serialize()).equals(bytes)) throw new Error();
  } catch {
    throw new Error("Malformed legacy or v0 channel transaction");
  }
  if (transaction.message.version === 0 && transaction.message.addressTableLookups.length !== 0) {
    throw new Error("Expected channel v0 transactions cannot use lookup tables");
  }
  const [signature] = transaction.signatures;
  if (!signature || signature.every(byte => byte === 0)) throw new Error("Missing channel transaction signature");
  return Buffer.from(signature);
}

function reportedSignature(bytes) {
  if (bytes[0] !== V1_PREFIX) {
    // Within PACKET_DATA_SIZE the signature count fits in one shortvec byte.
    // Exact wire matching authenticates the shape of the selected messages.
    const count = bytes[0];
    if (count === 0 || 1 + count * SIGNATURE_SIZE >= bytes.length) {
      throw new Error("Malformed legacy or v0 channel transaction envelope");
    }
    return bytes.subarray(1, 1 + SIGNATURE_SIZE);
  }

  // Stock getBlock can include v1 transactions. Only read their first signature
  // to detect an identity collision. The lab's expected actions use legacy or v0.
  // V1 writes the signatures after the message, using the count in its header.
  const signatureCount = bytes[1];
  const signatureStart = bytes.length - signatureCount * SIGNATURE_SIZE;
  const instructionCount = bytes[40];
  const accountCount = bytes[41];
  const minimumMessageSize = V1_HEADER_SIZE + accountCount * 32 + instructionCount * 4;
  if (bytes.length < V1_HEADER_SIZE || !signatureCount || signatureCount > accountCount
    || bytes[2] >= signatureCount || bytes[3] > accountCount - signatureCount
    || signatureStart < minimumMessageSize) {
    throw new Error("Malformed v1 channel transaction envelope");
  }
  return bytes.subarray(signatureStart, signatureStart + SIGNATURE_SIZE);
}

/** Match preauthorized legacy or lookup-free v0 wires in one operator-reported block.
 * The caller pins the RPC and authorizes the wires. Results record operator-observed execution.
 */
export async function readChannelBlockReceipts({ request, slot, predecessor, expectedWires }) {
  if (typeof request !== "function" || !Number.isSafeInteger(slot)
    || !Number.isSafeInteger(predecessor?.slot) || predecessor.slot < 0 || slot <= predecessor.slot
    || !validBlockhash(predecessor.blockhash)) {
    throw new Error("Invalid channel block request or predecessor");
  }
  if (!Array.isArray(expectedWires) || expectedWires.length === 0) {
    throw new Error("Expected at least one preauthorized channel wire");
  }
  const { slot: expectedParentSlot, blockhash: expectedParentHash } = predecessor;
  const expected = new Map();
  for (const wire of expectedWires) {
    const bytes = decodeWire(wire);
    if (bytes[0] === V1_PREFIX) throw new Error("Expected channel wire must use legacy or lookup-free v0");
    const signature = expectedSignature(bytes);
    const identity = signature.toString("hex");
    if (expected.has(identity)) throw new Error("Duplicate expected channel transaction signature");
    expected.set(identity, { wire, signature });
  }

  const block = await request("getBlock", [slot, {
    encoding: "base64", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false,
  }]);
  if (!block || !Array.isArray(block.transactions) || !validBlockhash(block.blockhash)
    || block.blockhash === expectedParentHash) {
    throw new Error("Missing or malformed full channel block");
  }
  if (block.parentSlot !== expectedParentSlot || block.previousBlockhash !== expectedParentHash) {
    throw new Error("Channel block does not extend the expected predecessor");
  }

  const receipts = [];
  const matched = new Set();
  for (const [transactionIndex, entry] of block.transactions.entries()) {
    const encoded = entry?.transaction;
    if (!Array.isArray(encoded) || encoded.length !== 2 || encoded[1] !== "base64") {
      throw new Error("Channel block transaction is not a base64 wire");
    }
    const [wire] = encoded;
    const identity = reportedSignature(decodeWire(wire)).toString("hex");
    const prepared = expected.get(identity);
    if (!prepared) continue;
    if (matched.has(identity)) throw new Error("Duplicate expected transaction in channel block");
    if (prepared.wire !== wire) throw new Error("Channel transaction differs from its expected wire");
    if (entry.meta?.err !== null) throw new Error("Channel transaction lacks a successful execution record");
    matched.add(identity);
    receipts.push({ signature: bs58.encode(prepared.signature), transactionIndex });
  }
  if (matched.size !== expected.size) throw new Error("Expected transaction missing from channel block");
  return {
    source: "operator-rpc",
    slot,
    blockhash: block.blockhash,
    parentSlot: block.parentSlot,
    previousBlockhash: block.previousBlockhash,
    receipts,
  };
}
