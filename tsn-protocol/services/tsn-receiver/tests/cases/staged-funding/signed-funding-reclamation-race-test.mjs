import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** Expired funding cannot be reclaimed by an ordinary claim. */
export async function signedFundingReclamationRaceTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context, "reclamation-race");
  await context.dependencies.workCollection.doc(work.id).set({ ...(await readWork(context, work.id)),
    status: "NODE_VERIFYING", nodeLease: { owner: "old-node", expiresAt: new Date(0).toISOString(), leaseId: work.id, version: 2 } });
  assert.equal(await context.leaseNode("ordinary-node", ["TIN_OPERATION", "TIN_DEBIT", "TCAP_EPOCH_ACCOUNTING"]), null);
  assert.equal((await readWork(context, work.id)).status, "NODE_VERIFYING");
}
