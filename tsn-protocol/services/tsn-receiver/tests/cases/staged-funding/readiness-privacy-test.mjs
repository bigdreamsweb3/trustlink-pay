import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";
import { responseJson } from "./response-json.mjs";

/** A complete ingress is encrypted for Node and remains ineligible until Node verifies it. */
export async function readinessPrivacyTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work } = await createReadyWork(context);
  const stored = await readWork(context, work.id);
  assert.equal(stored.status, "RECEIVED");
  assert.equal(stored.fundingPhase, "SIGNED_PERMIT");
  assert.doesNotMatch(JSON.stringify(stored), /private-1000000|private-route|senderWallet|fundingNote|senderFundingDepositPermit/);
  const response = await context.getPublicStatus({ NextResponse: { json: responseJson }, createHash,
    getWork: readWork.bind(null, context) }, {}, { params: Promise.resolve({ id: work.id }) });
  assert.equal(response.status, 200);
  assert.equal(response.data.status, "pending");
  assert.deepEqual(response.data.result, null);
  assert.doesNotMatch(JSON.stringify(response.data), /private-1000000|private-route|nodeEncryptedPayload|senderWallet|senderFundingDepositPermit/);
  assert.equal(await context.leaseCranker("synthetic-cranker", ["AUTHORIZED_FUNDING"]), null);
}
