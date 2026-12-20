import assert from "node:assert/strict";
import { test } from "node:test";
import { AddressLookupTableAccount, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { readChannelBlockReceipts } from "./channel-receipts.mjs";

const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const address = byte => new PublicKey(Buffer.alloc(32, byte));
const fixtureSignature = byte => Buffer.alloc(64, byte);
const predecessor = { slot: 27, blockhash: address(90).toBase58() };
const slot = 31;
const blockhash = address(77).toBase58();

// Dummy signatures distinguish fixture transactions without signing any wire.
function wire(byte, { version = "legacy", memo = "synthetic", lookup = false } = {}) {
  const lookupAddress = address(22);
  const table = new AddressLookupTableAccount({
    key: address(23),
    state: { deactivationSlot: (1n << 64n) - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [lookupAddress] },
  });
  const message = new TransactionMessage({
    payerKey: address(1),
    recentBlockhash: address(42).toBase58(),
    instructions: [new TransactionInstruction({
      programId: memoProgram,
      keys: lookup ? [{ pubkey: lookupAddress, isSigner: false, isWritable: false }] : [],
      data: Buffer.from(memo),
    })],
  });
  const compiled = version === 0 ? message.compileToV0Message(lookup ? [table] : []) : message.compileToLegacyMessage();
  return Buffer.from(new VersionedTransaction(compiled, [fixtureSignature(byte)]).serialize()).toString("base64");
}

function v1Wire(byte) {
  // V1 prefix/header/config, lifetime, counts, keys, one instruction, suffix signature.
  return Buffer.concat([
    Buffer.from([0x81, 1, 0, 1, 0, 0, 0, 0]), address(42).toBuffer(), Buffer.from([1, 2]),
    address(1).toBuffer(), memoProgram.toBuffer(), Buffer.from([1, 0, 1, 0, 65]), fixtureSignature(byte),
  ]).toString("base64");
}

function entry(wire, err = null) {
  return { transaction: [wire, "base64"], meta: { err } };
}

function block(transactions) {
  return { blockhash, parentSlot: predecessor.slot, previousBlockhash: predecessor.blockhash, transactions };
}

test("reads one full block and returns only expected wires in its reported order", async () => {
  const first = wire(11);
  const second = wire(12, { version: 0 });
  const calls = [];
  const result = await readChannelBlockReceipts({
    async request(method, params) {
      calls.push([method, params]);
      return block([
        entry(v1Wire(13)), entry(first), entry(wire(14), { InstructionError: [0, "GenericError"] }),
        entry(wire(15, { version: 0, lookup: true })), entry(second),
      ]);
    },
    slot, predecessor, expectedWires: [second, first],
  });
  assert.deepEqual(calls, [["getBlock", [slot, {
    encoding: "base64", transactionDetails: "full", maxSupportedTransactionVersion: 1, rewards: false,
  }]]]);
  assert.deepEqual(result, {
    source: "operator-rpc", slot, blockhash, parentSlot: predecessor.slot, previousBlockhash: predecessor.blockhash,
    receipts: [
      { signature: bs58.encode(fixtureSignature(11)), transactionIndex: 1 },
      { signature: bs58.encode(fixtureSignature(12)), transactionIndex: 4 },
    ],
  });
});

test("rejects invalid and conflicting expected wires before contacting RPC", async () => {
  const expected = wire(11);
  const trailing = Buffer.concat([Buffer.from(expected, "base64"), Buffer.from([0])]).toString("base64");
  async function request() { assert.fail("Invalid input should fail before requesting the block"); }
  for (const [expectedWires, error] of [
    [[], /at least one/],
    [[expected + "\n"], /encoding/],
    [[trailing], /Malformed/],
    [[wire(0)], /Missing channel transaction signature/],
    [[wire(12, { version: 0, lookup: true })], /lookup tables/],
    [[v1Wire(13)], /legacy or lookup-free v0/],
    [[expected, wire(11, { memo: "different" })], /Duplicate expected/],
  ]) {
    await assert.rejects(readChannelBlockReceipts({ request, slot, predecessor, expectedWires }), error);
  }
});

test("fails on missing, mutated, duplicated, or unsuccessful expected transactions", async () => {
  const expected = wire(11);
  for (const [transactions, error] of [
    [[entry(wire(13))], /missing/],
    [[entry(wire(11, { memo: "mutated" }))], /differs/],
    [[entry(v1Wire(11))], /differs/],
    [[entry(expected), entry(expected)], /Duplicate/],
    [[entry(expected, { InstructionError: [0, "GenericError"] })], /successful/],
    [[{ transaction: [expected, "base64"], meta: null }], /successful/],
    [[{ transaction: [expected, "base58"], meta: { err: null } }], /base64 wire/],
  ]) {
    await assert.rejects(readChannelBlockReceipts({
      request: async () => block(transactions), slot, predecessor, expectedWires: [expected],
    }), error);
  }
});

test("requires exact predecessor identity and surfaces an unavailable block", async () => {
  const expected = wire(11);
  const reported = block([entry(expected)]);
  const args = { slot, predecessor, expectedWires: [expected] };
  await assert.rejects(readChannelBlockReceipts({ ...args, request: async () => null }), /Missing or malformed/);
  await assert.rejects(readChannelBlockReceipts({
    ...args, request: async () => ({ ...reported, parentSlot: predecessor.slot + 1 }),
  }), /predecessor/);
  await assert.rejects(readChannelBlockReceipts({
    ...args, request: async () => ({ ...reported, previousBlockhash: address(88).toBase58() }),
  }), /predecessor/);
  const unavailable = new Error("BlockNotAvailable");
  let calls = 0;
  await assert.rejects(readChannelBlockReceipts({
    ...args, request: async () => { calls++; throw unavailable; },
  }), error => error === unavailable);
  assert.equal(calls, 1);
});
