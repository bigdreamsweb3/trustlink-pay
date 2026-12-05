import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { buildTinExitApprovalMessageV1, createTinExitNonceV1, signTinExitApprovalV1 } from "../dist/tin-exit-authorization.js";

const vector = JSON.parse(await readFile(new URL("../../../contracts/fixtures/tin-exit-approval-v1.json", import.meta.url), "utf8"));

test("TIN exit approval and connected owner signature match the Node vector", async context => {
  const unsigned = buildTinExitApprovalMessageV1(vector.approval);
  assert.equal(Buffer.from(unsigned).toString("utf8"), vector.message.join("\n"));
  context.mock.method(Date, "now", () => vector.nowSeconds * 1000);
  const key = nacl.sign.keyPair.fromSeed(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
  const publicKey = new PublicKey(key.publicKey);
  const wallet = { publicKey, async signMessage(message) { return nacl.sign.detached(message, key.secretKey); } };
  assert.deepEqual(await signTinExitApprovalV1(vector.approval, wallet), {
    ownerPublicKey: vector.ownerPublicKey, signature: vector.signature,
  });
  await assert.rejects(signTinExitApprovalV1({ ...vector.approval, expiresAt: String(vector.nowSeconds + 241) }, wallet), /expiry/);
  await assert.rejects(signTinExitApprovalV1(vector.approval, {
    publicKey,
    async signMessage(message) {
      this.publicKey = new PublicKey(vector.approval.destinationOwner);
      return nacl.sign.detached(message, key.secretKey);
    },
  }), /connected owner/);
});

test("TIN exit rejects noncanonical payouts and commits confidential opening data", () => {
  const approval = vector.approval;
  const message = vector.message.join("\n");
  for (const amountBaseUnits of ["0", "0002", "18446744073709551616", "2\n"]) {
    assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, amountBaseUnits }), /Exit amount/);
  }
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, destinationTokenAccount: approval.destinationOwner }), /associated token account/);
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, ownerSequence: "0" }), /sequence/);
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, previousMemoCommitment: "0".repeat(64) }), /Predecessor/);
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, balance: "2" }), /Insufficient TIN balance/);
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, expiresAtSlot: String(vector.currentSlot + 2001) }), /slot interval/);
  assert.throws(() => buildTinExitApprovalMessageV1({ ...approval, injected: true }), /field set/);
  assert.doesNotMatch(message, new RegExp(`${approval.nonce}|${approval.blinding}|${approval.balance}|${approval.routeKeyCommitment}`));
  for (const [field, value] of Object.entries({ nonce: "01".repeat(32), balance: "18446744073709551616", blinding: "45", routeKeyCommitment: "af".repeat(32) })) {
    assert.notEqual(Buffer.from(buildTinExitApprovalMessageV1({ ...approval, [field]: value })).toString("utf8"), message);
  }
  const nonce = createTinExitNonceV1();
  assert.match(nonce, /^[0-9a-f]{64}$/);
  assert.ok(BigInt(`0x${nonce}`) > 0n);
  assert.doesNotThrow(() => buildTinExitApprovalMessageV1({ ...approval, nonce }));
});
