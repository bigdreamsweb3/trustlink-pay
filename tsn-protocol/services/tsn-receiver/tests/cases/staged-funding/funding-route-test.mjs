import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createAuthorization } from "./create-authorization.mjs";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { responseJson } from "./response-json.mjs";
import { readWork } from "./read-work.mjs";

/** The retired attachment route is absent, and public status includes no private permit. */
export async function fundingRouteTest(fixture) {
  const payload = createAuthorization("route-privacy");
  assert.equal(typeof payload.senderFundingDepositPermit.ownerSignatureB64, "string");
  const context = createCaseDependencies(fixture);
  const work = await context.receive({ id: payload.paymentId, kind: "AUTHORIZED_FUNDING", payload });
  const response = await context.getPublicStatus({ NextResponse: { json: responseJson }, createHash,
    getWork: readWork.bind(null, context) }, {}, { params: Promise.resolve({ id: work.id }) });
  assert.equal(response.status, 200);
  assert.equal(response.data.status, "pending");
  assert.equal(response.data.kind, "AUTHORIZED_FUNDING");
  assert.doesNotMatch(JSON.stringify(response.data), /senderFundingDepositPermit|ownerSignatureB64|senderWallet|fundingNote/);
}
