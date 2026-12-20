import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** The signed lane bypasses expired nonfunding work while the ordinary claim retains accounting priority. */
export async function signedFundingLeaseTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "signed-fast-work");
  const stale = { id: "stale-tin", kind: "TIN_OPERATION", status: "NODE_VERIFYING", stateVersion: 2, payload: {},
    nodeLease: { owner: "old-node", expiresAt: new Date(0).toISOString(), leaseId: "stale-tin", version: 2 } };
  await context.dependencies.workCollection.doc(stale.id).set(stale);
  await context.dependencies.workCollection.doc("accounting-first").set({ id: "accounting-first", kind: "TCAP_EPOCH_ACCOUNTING",
    status: "RECEIVED", stateVersion: 1, payload: {} });
  const fast = await context.leaseNode("fast-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  assert.equal(fast.id, work.id);
  assert.equal(fast.fundingPhase, "SIGNED_PERMIT");
  assert.equal(fast.status, "NODE_VERIFYING");
  assert.deepEqual(await readWork(context, stale.id), stale, "fast pass must not reclaim unrelated expired work");
  const ordinary = await context.leaseNode("ordinary-node");
  assert.equal(ordinary.id, "accounting-first", "normal selection retains accounting priority after one funding claim");
}
