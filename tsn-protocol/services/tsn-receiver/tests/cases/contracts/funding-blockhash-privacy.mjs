import assert from "node:assert/strict";
import { signedPermitFixture } from "./funding-permit-fixture.mjs";

export function caseFundingBlockhashPrivacy(createReceivedWork, publicCoordinationPayload, compactAuthorizedFundingVerification, compactVerificationPayload, verifiedPayloadForWork, paymentReceiptVerification, encryptPayloadForNode, decryptPayloadForNode) {
  const permit = signedPermitFixture();
  const ingress = { paymentId: "synthetic-payment", senderFundingDepositPermit: permit, senderFundingMode: "tcap_funded_note_v1" };
  const envelopeDependencies = { environment: { TSN_RECEIVER_NODE_PAYLOAD_KEY: "23".repeat(32) } };
  const envelope = encryptPayloadForNode(envelopeDependencies, ingress);
  const work = createReceivedWork({ id: "synthetic-funding", kind: "AUTHORIZED_FUNDING", payload: { paymentId: ingress.paymentId, recipientHash: "synthetic-recipient", nodeEncryptedPayload: envelope } });
  assert.deepEqual(decryptPayloadForNode(envelopeDependencies, envelope), ingress);
  assert.equal(Object.hasOwn(work.payload, "senderFundingDepositPermit"), false);
  assert.doesNotMatch(JSON.stringify(work.payload), /senderFundingDepositPermit|ownerSignatureB64/);
  assert.throws(createReceivedWork.bind(null, { kind: "AUTHORIZED_FUNDING", payload: { paymentId: ingress.paymentId, senderFundingDepositPermit: permit } }), /UNSUPPORTED_PAYLOAD_FIELD/);
  const verification = compactAuthorizedFundingVerification(work.payload, { verificationType: "TSN_AUTHORIZED_FUNDING", verifiedPayload: ingress });
  const verified = { ...work, status: "VERIFIED", verification };
  assert.deepEqual(verifiedPayloadForWork(verified).senderFundingDepositPermit, permit);
  assert.deepEqual(publicCoordinationPayload(verified), { paymentId: ingress.paymentId });
  const receipt = paymentReceiptVerification({ compactVerificationPayload, verifiedPayloadForWork }, verified);
  const confirmed = { ...verified, status: "CONFIRMED", verification: receipt, result: { signature: "synthetic-confirmed-funding" } };
  assert.equal(Object.hasOwn(verifiedPayloadForWork(confirmed), "senderFundingDepositPermit"), false);
  assert.deepEqual(confirmed.result, { signature: "synthetic-confirmed-funding" });
}
