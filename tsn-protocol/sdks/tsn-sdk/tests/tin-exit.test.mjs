import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import nacl from "tweetnacl";
import { buildTinExitApprovalMessageV1 } from "../dist/tin-exit-authorization.js";
import { reviewTinExitV1, sendTinExitV1 } from "../dist/tin-exit.js";

const vector = JSON.parse(await readFile(new URL("../../../contracts/fixtures/tin-exit-approval-v1.json", import.meta.url), "utf8"));
const { nonce, balance, blinding, ...preparedFields } = vector.approval;
const { destinationOwner, tokenMintAddress, amountBaseUnits, tokenProgram, destinationTokenAccount, senderTin, deploymentCommitment } = preparedFields;
const terms = { recipientWallet: destinationOwner, tokenMintAddress, amount: "18446744073.709551615" };
const flatReview = { ...terms, source: "tin", tokenProgram, destinationTokenAccount, amountBaseUnits, decimals: 9, payoutAvailable: false };
const review = { ...flatReview, payoutAvailable: true };
const workId = "exit-work-1";
const prepared = { payoutAvailable: true, context: { ...preparedFields, ownerPublicKey: vector.ownerPublicKey, workId } };
const ownerKey = nacl.sign.keyPair.fromSeed(Uint8Array.from({ length: 32 }, (_, index) => index + 1));

function sendParams(context) {
  context.mock.method(Date, "now", () => vector.nowSeconds * 1000);
  const calls = { prepare: [], openings: [], sign: [], submit: [] };
  const ownerWallet = {
    publicKey: new PublicKey(ownerKey.publicKey),
    async signMessage(message) { calls.sign.push(Uint8Array.from(message)); return nacl.sign.detached(message, ownerKey.secretKey); },
  };
  const executor = {
    async prepare(body) { calls.prepare.push(body); return prepared; },
    async submit(body) { calls.submit.push(body); return { workId, status: "RECEIVED", stateVersion: 1 }; },
  };
  return {
    calls,
    params: { review, senderTin, ownerWallet, expectedDeploymentCommitment: deploymentCommitment, workId, executor, retryState: {},
      async loadOpening(context) {
        calls.openings.push(context);
        return { balance, blinding, routeKeyCommitment: preparedFields.routeKeyCommitment, ownerSequence: preparedFields.ownerSequence,
          previousMemoCommitment: preparedFields.previousMemoCommitment };
      },
    },
  };
}

test("TIN exit review validates exact flat XP return values without requesting consent", async () => {
  const requests = [];
  const checked = await reviewTinExitV1({ ...terms, amount: ` ${terms.amount} `, client: {
    async review(request) { requests.push(request); return flatReview; },
  } });
  assert.deepEqual(requests, [{ ...terms, source: "tin" }]);
  assert.deepEqual(checked, flatReview);
  const otherProgram = TOKEN_2022_PROGRAM_ID.toBase58();
  const otherAta = PublicKey.findProgramAddressSync([
    new PublicKey(destinationOwner).toBytes(), TOKEN_2022_PROGRAM_ID.toBytes(), new PublicKey(tokenMintAddress).toBytes(),
  ], ASSOCIATED_TOKEN_PROGRAM_ID)[0].toBase58();
  assert.equal((await reviewTinExitV1({ ...terms, client: {
    async review() { return { ...flatReview, tokenProgram: otherProgram, destinationTokenAccount: otherAta }; },
  } })).destinationTokenAccount, otherAta);
  for (const patch of [
    { payoutAvailable: "true" }, { payoutAvailable: undefined }, { source: "wallet" }, { recipientWallet: tokenMintAddress },
    { tokenMintAddress: destinationOwner }, { tokenProgram: otherProgram }, { amount: "2" }, { amountBaseUnits: "2" },
    { decimals: 8 }, { destinationTokenAccount: destinationOwner },
  ]) {
    await assert.rejects(reviewTinExitV1({ ...terms, client: { async review() { return { ...flatReview, ...patch }; } } }));
  }
  await assert.rejects(reviewTinExitV1({ ...terms, amount: "1e2", client: {
    async review() { assert.fail("invalid input reached the review transport"); },
  } }), /positive plain decimal/);
});

test("TIN exit cannot open, sign, or submit against an unavailable or substituted execution context", async context => {
  const { params, calls } = sendParams(context);
  await assert.rejects(sendTinExitV1({ ...params, review: flatReview }), /payout is unavailable/);
  assert.deepEqual(calls, { prepare: [], openings: [], sign: [], submit: [] });
  for (const ready of [{ payoutAvailable: false },
    { ...prepared, context: { ...prepared.context, destinationOwner: tokenMintAddress } },
    { ...prepared, context: { ...prepared.context, deploymentCommitment: "03".repeat(32) } },
    { ...prepared, context: { ...prepared.context, expiresAt: String(vector.nowSeconds) } },
  ]) {
    await assert.rejects(sendTinExitV1({ ...params, executor: { ...params.executor, async prepare() { return ready; } } }));
  }
  await assert.rejects(sendTinExitV1({ ...params, async loadOpening(context) {
    return { ...await params.loadOpening(context), ownerSequence: "2" };
  } }), /opening does not match/);
  assert.equal(calls.sign.length, 0);
  assert.equal(calls.submit.length, 0);
});

test("uncertain TIN exit submission keeps an exact signed attempt and refuses replacements", async context => {
  const { params, calls } = sendParams(context);
  const submit = params.executor.submit;
  params.executor.submit = async body => {
    if (calls.submit.length === 0) { calls.submit.push(body); throw new Error("response lost after acceptance"); }
    return submit(body);
  };
  await assert.rejects(sendTinExitV1(params), /Check the same work ID/);
  assert.equal(calls.prepare.length, 1);
  assert.equal(calls.openings.length, 1);
  assert.equal(calls.sign.length, 1);
  assert.equal(params.retryState.attempt.requestJson, calls.submit[0]);
  assert.ok(Object.isFrozen(params.retryState.attempt));
  assert.deepEqual(calls.prepare[0], { ...review, senderTin, workId, ownerPublicKey: vector.ownerPublicKey });
  const wire = JSON.parse(calls.submit[0]);
  assert.equal(wire.workId, workId);
  assert.equal(wire.context.destinationTokenAccount, destinationTokenAccount);
  assert.equal(wire.context.amountBaseUnits, amountBaseUnits);
  assert.equal(wire.context.balance, balance);
  assert.match(wire.context.nonce, /^[a-f0-9]{64}$/);
  assert.deepEqual(buildTinExitApprovalMessageV1(wire.context), calls.sign[0]);
  assert.ok(nacl.sign.detached.verify(calls.sign[0], Buffer.from(wire.approval.signature, "hex"), ownerKey.publicKey));

  await assert.rejects(sendTinExitV1({ ...params, workId: "another-work" }), /original work/);
  await assert.rejects(sendTinExitV1({ ...params, executor: { ...params.executor } }), /original work/);
  await assert.rejects(sendTinExitV1({ ...params, review: flatReview }), /payout is unavailable/);
  assert.equal(calls.submit.length, 1);

  const recovered = await sendTinExitV1(params);
  assert.deepEqual(recovered, { workId, status: "RECEIVED", stateVersion: 1 });
  assert.equal(calls.submit[0], calls.submit[1]);
  assert.equal(calls.sign.length, 1);
  assert.equal(calls.prepare.length, 1);
  assert.equal(params.retryState.attempt.requestJson, undefined);
  assert.deepEqual(await sendTinExitV1(params), recovered);
  assert.equal(calls.submit.length, 2);
});
