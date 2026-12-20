import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** An ordinary claim cannot take a queued signed-permit funding item. */
export async function signedFundingFilterRaceTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "filter-race");
  assert.equal(await context.leaseNode("ordinary-node"), null);
  assert.equal((await readWork(context, work.id)).status, "RECEIVED");
  assert.equal((await context.leaseNode("funding-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT")).id, work.id);
}
