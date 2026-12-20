import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** Both lease lanes see permit-bearing funding in their valid states. */
export async function fundingCrankerQueryTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "lease-query");
  const claimed = await context.leaseNode("synthetic-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  assert.equal(claimed.id, work.id);
  assert.equal(claimed.fundingPhase, "SIGNED_PERMIT");
  assert.equal((await readWork(context, work.id)).status, "NODE_VERIFYING");
}
export async function signedFundingNodeQueryTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "node-query");
  assert.equal((await readWork(context, work.id)).fundingPhase, "SIGNED_PERMIT");
  assert.equal(await context.leaseNode("ordinary-node"), null);
  assert.equal((await context.leaseNode("funding-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT")).id, work.id);
}
