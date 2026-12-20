import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { signFundingVerification } from "./sign-funding-verification.mjs";
import { readWork } from "./read-work.mjs";
import { responseJson } from "./response-json.mjs";

/** A failed lease can be replaced only before an atomic transaction is signed. */
export async function latePermitConfirmationTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "late-confirmation");
  const leased = await context.leaseNode("synthetic-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  await context.transition({ id: work.id, actor: "node", owner: "synthetic-node", expectedVersion: leased.stateVersion,
    status: "VERIFIED", evidence: signFundingVerification(context, leased) });
  const owner = "synthetic-cranker";
  const funding = await context.leaseCranker(owner, ["AUTHORIZED_FUNDING"]);
  assert.equal(funding.id, work.id);
  assert.equal(funding.fundingPermit.digest.length, 64);
  const rejected = await context.transition({ id: work.id, actor: "cranker", owner: "other-cranker", expectedVersion: funding.stateVersion,
    status: "FAILED", evidence: { reason: "LEASE_NOT_HELD" } });
  assert.equal(rejected, undefined);
  assert.equal((await readWork(context, work.id)).status, "CRANKER_LEASED");
  assert.deepEqual(context.crankerWakes, ["VERIFIED"]);
}
