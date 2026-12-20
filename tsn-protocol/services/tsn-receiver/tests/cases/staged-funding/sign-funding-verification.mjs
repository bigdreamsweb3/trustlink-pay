import { createHash, sign } from "node:crypto";

/** Synthetic final verification binds the exact atomic funding projection. */
export function signFundingVerification(context, work) {
  const verifiedPayload = {
    ...work.payload,
    tcapCreditTransition: {
      atomicDeposit: true,
      tcapConfig: work.payload.senderFundingDepositPermit.terms.config,
      assetEntry: work.payload.senderFundingDepositPermit.terms.assetEntry,
      reserveState: work.payload.senderFundingDepositPermit.terms.target,
      fundingRootAccount: work.payload.senderFundingDepositPermit.terms.fundingRoot,
      proof: { publicInputs: Array.from({ length: 13 }, () => "01".repeat(32)) },
    },
  };
  const evidence = { verificationType: "TSN_TCAP_GPRU_HIDDEN_HEAD_V1", verifiedPayload };
  const attestation = { version: 1, algorithm: "Ed25519", workId: work.id, workKind: work.kind, decision: "VERIFIED",
    inputPayloadCommitment: work.payloadCommitment, evidenceCommitment: context.nodeCommitment(evidence),
    executionPayloadCommitment: context.nodeCommitment(context.contract.crankerExecutionPayload(work.kind, verifiedPayload)),
    verificationType: evidence.verificationType, leaseId: work.nodeLease.leaseId, leaseVersion: work.nodeLease.version,
    nodeId: work.nodeLease.owner, keyId: createHash("sha256").update(context.nodePublic).digest("hex").slice(0, 24),
    signedAt: new Date().toISOString() };
  attestation.signatureBase64 = sign(null, context.attestationMessage(attestation), context.nodeKeys.privateKey).toString("base64");
  return { ...evidence, nodeAttestation: attestation };
}
