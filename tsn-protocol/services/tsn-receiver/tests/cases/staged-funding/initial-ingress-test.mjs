import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createAuthorization } from "./create-authorization.mjs";
import { readWork } from "./read-work.mjs";

/** Funding ingress is durable, encrypted and idempotent without a separate settlement identity. */
export async function initialIngressTest(fixture) {
  const context = createCaseDependencies(fixture);
  const payload = createAuthorization("message-only-work");
  const input = { id: "message-only-work", kind: "AUTHORIZED_FUNDING", payload };
  const work = await context.receive(input);
  assert.equal(work.status, "RECEIVED");
  assert.equal(work.fundingPhase, "SIGNED_PERMIT");
  assert.equal(work.fundingPermit.digest.length, 64);
  const stored = await readWork(context, work.id);
  assert.doesNotMatch(JSON.stringify(stored), /senderAuthorizationSignature|senderAuthorizationMessage|fundingNote|senderWallet|senderFundingDepositPermit/);
  assert.deepEqual((await context.forNode(work.id)).payload, payload);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  assert.deepEqual(await context.receive(input), stored);
  assert.deepEqual(context.nodeWakes, ["AUTHORIZED_FUNDING"]);
  assert.deepEqual(context.crankerWakes, []);
  await assert.rejects(context.receive.bind(null, { ...input, payload: { ...payload, amount: 2 } }), /IDEMPOTENCY_CONFLICT/);
  assert.equal(await context.leaseCranker("synthetic-cranker", ["AUTHORIZED_FUNDING"]), null);
}
