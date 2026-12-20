import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createAuthorization } from "./create-authorization.mjs";
import { signFundingVerification } from "./sign-funding-verification.mjs";
import { readWork } from "./read-work.mjs";
import { signedPermitFixture } from "../contracts/funding-permit-fixture.mjs";

/** A Node attestation binds the same permit and atomic transition that a Cranker executes. */
export async function readinessAttestationTest(fixture) {
  const context = createCaseDependencies(fixture);
  const payload = createAuthorization("ready-attestation-work");
  await context.receive({ id: payload.paymentId, kind: "AUTHORIZED_FUNDING", payload });
  const work = await context.leaseNode("synthetic-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  const before = await readWork(context, work.id);
  const evidence = signFundingVerification(context, work);
  await assert.rejects(context.transition({ id: work.id, actor: "node", owner: "synthetic-node", expectedVersion: work.stateVersion,
    status: "VERIFIED", evidence: { ...evidence, verifiedPayload: { ...evidence.verifiedPayload,
      senderFundingDepositPermit: signedPermitFixture({ amountBaseUnits: "1000001" }) } } }), /NODE_ATTESTATION_CONTEXT_MISMATCH/);
  await context.transition({ id: work.id, actor: "node", owner: "synthetic-node", expectedVersion: work.stateVersion,
    status: "VERIFIED", evidence });
  assert.equal((await readWork(context, work.id)).status, "VERIFIED");
  assert.notDeepEqual(await readWork(context, work.id), before);
}
