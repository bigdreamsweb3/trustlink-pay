import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createAuthorization } from "./create-authorization.mjs";
import { readWork } from "./read-work.mjs";

/** Permit binding stays on the original work and no settlement item is created. */
export async function signedAttachmentTest(fixture) {
  const context = createCaseDependencies(fixture);
  const payload = createAuthorization();
  const work = await context.receive({ id: payload.paymentId, kind: "AUTHORIZED_FUNDING", payload });
  const stored = await readWork(context, work.id);
  assert.equal(stored.fundingPhase, "SIGNED_PERMIT");
  assert.equal(stored.status, "RECEIVED");
  assert.equal(stored.fundingPermit.digest.length, 64);
  assert.doesNotMatch(JSON.stringify(stored), /senderFundingDepositPermit|ownerSignatureB64|private-1000000|private-route/);
  assert.deepEqual((await context.forNode(work.id)).payload, payload);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  assert.deepEqual(context.nodeWakes, ["AUTHORIZED_FUNDING"]);
  assert.deepEqual(context.crankerWakes, []);
  assert.equal(await context.leaseCranker("synthetic-cranker", ["AUTHORIZED_FUNDING"]), null);
  const leased = await context.leaseNode("synthetic-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  assert.equal(leased.id, work.id);
  assert.deepEqual(leased.payload, payload);
}
