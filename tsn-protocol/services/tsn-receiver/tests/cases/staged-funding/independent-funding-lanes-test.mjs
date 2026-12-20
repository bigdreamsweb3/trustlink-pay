import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** Only the explicit funding phase can claim permit-bearing funding; ordinary work stays separate. */
export async function independentFundingLanesTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "signed-independent");
  assert.equal(await context.leaseNode("ordinary-node", ["AUTHORIZED_FUNDING"]), null);
  assert.equal(work.fundingPhase, "SIGNED_PERMIT");
  assert.equal((await readWork(context, work.id)).status, "RECEIVED");
  assert.equal(await context.leaseNode("ordinary-node", ["TIN_OPERATION", "TIN_DEBIT", "TCAP_EPOCH_ACCOUNTING"]), null);
  const signed = await context.leaseNode("funding-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  assert.equal(signed.id, work.id);
  assert.equal(signed.fundingPhase, "SIGNED_PERMIT");
  assert.equal(signed.status, "NODE_VERIFYING");
  assert.equal(await context.leaseNode("ordinary-node", ["AUTHORIZED_FUNDING"]), null);
}
