import assert from "node:assert/strict";
import { test } from "node:test";
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  buildChannelCheckpoint, buildChannelDeposit, buildChannelInitialization, buildChannelVerifierSetup,
  buildChannelMemos, buildCloseChannelMemos, deriveChannelAddresses,
} from "./transactions.mjs";

const key = byte => new PublicKey(Buffer.alloc(32, byte));
const mint = key(31);
const publisher = key(32);
const authority = key(33);
const destination = key(34);
const route = deriveChannelAddresses(mint, Buffer.alloc(32, 42));
const circuitCommitment = Buffer.alloc(32, 12);
const asset = 7n;
const verifier = buildChannelVerifierSetup({
  authority,
  motherEscrow: key(35),
  circuitCommitment,
  key: {
    alpha: Buffer.alloc(64, 1), beta: Buffer.alloc(128, 2),
    gamma: Buffer.alloc(128, 3), delta: Buffer.alloc(128, 4),
    ic: Array.from({ length: 12 }, (_, index) => Buffer.alloc(64, index + 5)),
  },
});
const records = [
  { intentCommitment: 18n, memos: [Buffer.alloc(128, 1), Buffer.alloc(128, 2)] },
  { intentCommitment: 19n, memos: [Buffer.alloc(128, 3), Buffer.alloc(128, 4)] },
];

function serialize(instruction) {
  const tx = new Transaction({ feePayer: publisher, recentBlockhash: SystemProgram.programId.toBase58() });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), instruction);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

test("channel funding uses its own vault and canonical funding PDA", () => {
  const other = deriveChannelAddresses(mint, Buffer.alloc(32, 43));
  const native = PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1")],
    buildChannelDeposit({ depositor: authority, route, amount: 100n, noteCommitment: 11n }).programId)[0];
  assert(!route.channel.equals(other.channel));
  assert(!route.vault.equals(other.vault));
  assert(!route.fundingRoot.equals(other.fundingRoot));
  assert(!route.fundingRoot.equals(native));
  const deposit = buildChannelDeposit({ depositor: authority, route, amount: 100n, noteCommitment: 11n });
  assert(deposit.keys[4].pubkey.equals(route.fundingRoot));
  assert(deposit.keys[6].pubkey.equals(route.vault));
  assert.equal(deposit.data.length, 48);
  assert.equal(deposit.data.readBigUInt64LE(8), 100n);
  assert.throws(() => buildChannelDeposit({ depositor: authority, route, amount: 0n, noteCommitment: 11n }));
});

test("publication and proof instructions bind the exact public data and fit standard Solana packets", () => {
  const memos = buildChannelMemos({ publisher, route, asset, firstSequence: 0n, records });
  const copied = buildChannelMemos({ publisher: key(36), route, asset, firstSequence: 0n, records });
  assert.equal(copied.digest, memos.digest);
  assert(!copied.publication.equals(memos.publication));
  assert.equal(memos.instruction.data.length, 624);
  assert.deepEqual(memos.instruction.data.subarray(112), Buffer.concat(records.flatMap(record => record.memos)));
  assert(buildCloseChannelMemos({ publisher, route, digest: memos.digest }).keys[1].pubkey.equals(memos.publication));

  const args = { route, asset, publisher, keyCommitment: verifier.keyCommitment };
  const proof = {
    a: Buffer.alloc(64, 5), b: Buffer.alloc(128, 6), c: Buffer.alloc(64, 7),
    publicInputs: [BigInt("0x" + route.scope.toString("hex")), asset, 8n, 9n, 0n, memos.digest, 13n, 1n, 0n, 0n, 0n],
  };
  const noPayout = buildChannelCheckpoint({ ...args, proof });
  assert(noPayout.keys[11].pubkey.equals(noPayout.programId));
  const limb = BigInt("0x" + destination.toBuffer().subarray(0, 16).toString("hex"));
  const payoutProof = { ...proof, publicInputs: [...proof.publicInputs.slice(0, 8), 25n, limb, limb] };
  const payout = buildChannelCheckpoint({ ...args, proof: payoutProof });
  assert(payout.keys[11].pubkey.equals(destination));
  assert(payout.keys[11].isWritable);
  assert(payout.keys[4].pubkey.equals(memos.publication));
  assert.equal(payout.data.length, 384);
  assert.equal(payout.data.readBigUInt64LE(120), 25n);
  assert.deepEqual(payout.data.subarray(128, 192), proof.a);
  assert.throws(() => buildChannelCheckpoint({ ...args, asset: 8n, proof }), /scope or asset/);
  assert.throws(() => buildChannelCheckpoint({ ...args, proof: {
    ...payoutProof, publicInputs: [...proof.publicInputs.slice(0, 8), 25n, 0n, 0n],
  } }), /amount and destination/);

  for (const ix of [memos.instruction, noPayout, payout]) {
    assert(serialize(ix).length <= 1232);
  }
});

test("verifier enrollment wires bound a complete immutable key", () => {
  assert.equal(verifier.writes.length, 3);
  assert.deepEqual(verifier.writes.map(ix => ix.data[8]), [0, 4, 8]);
  assert(verifier.writes.every(ix => ix.data.readUInt32LE(9) === 4));
  assert.equal(verifier.initialize.data.length, 520);
  const initialize = buildChannelInitialization({
    governance: authority, route, circuitCommitment, keyCommitment: verifier.keyCommitment,
  });
  assert(initialize.keys[10].pubkey.equals(verifier.verifier));
  assert.deepEqual(initialize.data.subarray(72), verifier.keyCommitment);
  for (const ix of [verifier.initialize, ...verifier.writes, verifier.enable, initialize]) {
    assert(serialize(ix).length <= 1232);
  }
});
