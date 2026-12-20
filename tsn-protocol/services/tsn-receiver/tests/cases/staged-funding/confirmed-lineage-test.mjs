import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { signFundingVerification } from "./sign-funding-verification.mjs";
import { readWork } from "./read-work.mjs";
import { responseJson } from "./response-json.mjs";

/** A confirmed atomic funding receipt preserves the encrypted original permit for Node recovery. */
export async function confirmedLineageTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work, payload } = await createReadyWork(context);
  const leased = await context.leaseNode("synthetic-node", ["AUTHORIZED_FUNDING"], "SIGNED_PERMIT");
  const evidence = signFundingVerification(context, leased);
  await context.transition({ id: work.id, actor: "node", owner: "synthetic-node", expectedVersion: leased.stateVersion,
    status: "VERIFIED", evidence });
  const funding = await context.leaseCranker("synthetic-cranker", ["AUTHORIZED_FUNDING"]);
  assert.equal(funding.id, work.id);
  const execution = fixture.contract.crankerExecutionPayload(funding.kind, fixture.contract.verifiedPayloadForWork(funding));
  assert.deepEqual(execution, evidence.verifiedPayload);
  const fence = { id: work.id, owner: "synthetic-cranker", expectedVersion: funding.stateVersion };
  const signature = "2".repeat(86);
  const signature2 = "3".repeat(86);
  const report = { ...fence, actor: "cranker", status: "CONFIRMED", evidence: { signature: signature2,
    stage: "TCAP_FUND_AND_TIN_CREDIT_V1_CONFIRMED", permitDigest: funding.fundingPermit.digest,
    authorizationDigest: execution.tcapCreditTransition.authorizationDigest,
    sequence: String(execution.tcapCreditTransition.tcapRootSequence) } };
  const evidenceCheckpoint = { signature, stage: "TCAP_FUND_AND_TIN_CREDIT_V1_SIGNED", blockhash: "1".repeat(31) + "2",
    lastValidBlockHeight: 150, wireSha256: "de".repeat(32), wireBytes: 720, permitDigest: funding.fundingPermit.digest,
    authorizationDigest: execution.tcapCreditTransition.authorizationDigest,
    sequence: String(execution.tcapCreditTransition.tcapRootSequence) };
  const checkpoint = context.recordSettlementSubmission.bind(null, context.dependencies);
  await checkpoint({ ...fence, evidence: evidenceCheckpoint });
  await checkpoint({ ...fence, evidence: evidenceCheckpoint });
  await assert.rejects(checkpoint({ ...fence, evidence: { ...evidenceCheckpoint, wireSha256: "dc".repeat(32) } }), /SUBMISSION_ALREADY_RECORDED/);
  await context.transition(report);
  const confirmed = await readWork(context, work.id);
  assert.equal(confirmed.status, "CONFIRMED");
  assert.equal(confirmed.result.stage, report.evidence.stage);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  const receipt = fixture.contract.verifiedPayloadForWork(confirmed);
  assert.equal(Object.hasOwn(receipt, "senderFundingDepositPermit"), false);
  assert.deepEqual((await context.forNode(work.id)).payload, payload);
  const publicStatus = await context.getPublicStatus({ NextResponse: { json: responseJson }, createHash,
    getWork: readWork.bind(null, context) }, {}, { params: Promise.resolve({ id: work.id }) });
  assert.equal(publicStatus.data.result.signature, signature2);
  assert.doesNotMatch(JSON.stringify(publicStatus.data), /senderFundingDepositPermit|ownerSignatureB64|private-1000000|private-route|nodeEncryptedPayload|wireSha256/);
  assert.deepEqual(context.crankerWakes, ["VERIFIED"]);
}
