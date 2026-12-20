import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import test from "node:test";
import { utils } from "@coral-xyz/anchor";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { prepareSponsoredTcapDeposit } from "@trustlink/tsn-cranker-sdk";
import { buildTcapDepositPermitInstructions, createTcapDepositPermit } from "@trustlink/tsn-sdk/tcap-deposit-permit";

const payer = Keypair.fromSeed(Buffer.alloc(32, 2));
const ownerSeed = Buffer.alloc(32, 1);
const owner = Keypair.fromSeed(ownerSeed).publicKey;
const ownerKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), ownerSeed]), format: "der", type: "pkcs8" });
const key = byte => new PublicKey(Buffer.alloc(32, byte));
const blockhash = key(80).toBase58();

function fixture(expiresAt = Math.floor(Date.now() / 1000) + 120) {
  const terms = { route: "native", owner, source: key(13), config: key(14), assetEntry: key(15), mint: key(16),
    tokenProgram: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), target: key(17), vault: key(18), fundingRoot: key(19),
    amountBaseUnits: 75n, fundingNoteCommitment: "00".repeat(31) + "01", expiresAt };
  const permit = createTcapDepositPermit(terms);
  return { terms, permit, ownerSignature: sign(null, permit.message, ownerKey) };
}
function rpcFixture() {
  const calls = [];
  return { calls, connection: {
    async getLatestBlockhashAndContext(commitment) {
      calls.push("blockhash"); assert.equal(commitment, "confirmed");
      return { context: { slot: 120 }, value: { blockhash, lastValidBlockHeight: 400 } };
    },
  } };
}
function describeInstruction(instruction) {
  return { program: instruction.programId.toBase58(),
    accounts: instruction.keys.map(({ pubkey, isSigner, isWritable }) => [pubkey.toBase58(), isSigner, isWritable]),
    data: instruction.data.toString("hex") };
}

test("sponsors the exact 12-account SDK instructions with a fresh confirmed blockhash and no receipt read", async () => {
  const { terms, ownerSignature } = fixture();
  const { connection, calls } = rpcFixture();
  const result = await prepareSponsoredTcapDeposit(connection, terms, ownerSignature, payer);
  assert.equal(result.status, "SIGNED");
  assert.deepEqual(calls, ["blockhash"]);
  assert.deepEqual(result.blockhashContext, { blockhash, lastValidBlockHeight: 400, contextSlot: 120 });
  const transaction = Transaction.from(result.wire);
  assert.equal(transaction.recentBlockhash, blockhash);
  assert.ok(transaction.verifySignatures());
  assert.equal(transaction.signatures.length, 1);
  assert.equal(result.signature, utils.bytes.bs58.encode(transaction.signature));
  assert.deepEqual(transaction.instructions.map(describeInstruction),
    buildTcapDepositPermitInstructions(terms, ownerSignature, payer.publicKey).map(describeInstruction));
  assert.equal(transaction.instructions[1].keys.length, 12);
});

test("owner approval is checked before blockhash issuance", async () => {
  const { terms } = fixture();
  const { connection, calls } = rpcFixture();
  await assert.rejects(prepareSponsoredTcapDeposit(connection, terms, Buffer.alloc(64), payer), /Invalid owner signature/);
  assert.deepEqual(calls, []);
});

test("an expired permit never reaches blockhash issuance", async () => {
  const { terms, ownerSignature } = fixture(1);
  const { connection, calls } = rpcFixture();
  await assert.rejects(prepareSponsoredTcapDeposit(connection, terms, ownerSignature, payer), /permit expired/);
  assert.deepEqual(calls, []);
});
