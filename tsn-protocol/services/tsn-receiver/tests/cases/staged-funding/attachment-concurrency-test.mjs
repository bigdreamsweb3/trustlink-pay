import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";
import { signedPermitFixture } from "../contracts/funding-permit-fixture.mjs";
import { permitKey } from "../contracts/funding-permit-fixture.mjs";

/** Conflicting concurrent permit submissions leave one original work item. */
export async function attachmentConcurrencyTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work, payload } = await createReadyWork(context);
  const other = { ...payload, senderFundingDepositPermit: signedPermitFixture({ vault: permitKey(22), expiresAt: payload.senderFundingDepositPermit.terms.expiresAt }) };
  const results = await Promise.allSettled([
    context.receive({ id: work.id, kind: "AUTHORIZED_FUNDING", payload }),
    context.receive({ id: work.id, kind: "AUTHORIZED_FUNDING", payload: other }),
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  const stored = await readWork(context, work.id);
  assert.equal(stored.stateVersion, work.stateVersion);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  assert.deepEqual(context.nodeWakes, ["AUTHORIZED_FUNDING"]);
}
