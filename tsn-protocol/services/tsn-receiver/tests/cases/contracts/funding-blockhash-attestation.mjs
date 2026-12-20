import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { signedPermitFixture, permitKey } from "./funding-permit-fixture.mjs";

export function caseFundingBlockhashAttestation(assertNodeVerificationAttestation, createReceivedWork, crankerExecutionPayload, nodeCommitment, attestationMessage) {
  const keys = generateKeyPairSync("ed25519");
  const raw = keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const dependencies = { clock: Date, environment: { TSN_NODE_VERIFICATION_PUBLIC_KEY: raw.toString("hex") } };
  const work = { ...createReceivedWork({ id: "synthetic-funding", kind: "AUTHORIZED_FUNDING", payload: { paymentId: "synthetic-payment" } }), status: "NODE_VERIFYING", stateVersion: 2, nodeLease: { owner: "synthetic-node", leaseId: "synthetic-lease", version: 2, expiresAt: "2099-01-01T00:00:00Z" } };
  const permit = signedPermitFixture();
  const verifiedPayload = { senderFundingDepositPermit: permit, senderFundingMode: "tcap_funded_note_v1", tcapCreditTransition: {
    atomicDeposit: true, fundingRootAccount: permit.terms.fundingRoot, assetEntry: permit.terms.assetEntry,
    reserveState: permit.terms.target, tcapConfig: permit.terms.config, fundingBaseRoot: "01".repeat(32),
    fundingBaseCount: "0", previousTcapRoot: "01".repeat(32), tcapRootSequence: "2", tokenId: 1,
    amountCommitment: "01".repeat(32), nullifier: "02".repeat(32), accountingEpoch: permitKey(20),
    commitmentRoot: permitKey(21), validAfterSlot: "1", expiresAtSlot: "100", authorizationDigest: "03".repeat(32),
    proof: { publicInputs: Array.from({ length: 13 }, () => "01".repeat(32)), proofA: "01".repeat(64),
      proofB: "01".repeat(128), proofC: "01".repeat(64), actionKind: 1, tokenId: 1,
      amountCommitment: "01".repeat(32), authorizationCommitment: "01".repeat(32) },
    memoPayload: "TSN_GPRU_HEAD_V1:demo", memoCommitment: "04".repeat(32), memoDocument: {},
  } };
  const evidence = { verificationType: "TSN_AUTHORIZED_FUNDING", verifiedPayload };
  const attestation = { version: 1, algorithm: "Ed25519", workId: work.id, workKind: work.kind, decision: "VERIFIED", inputPayloadCommitment: work.payloadCommitment, evidenceCommitment: nodeCommitment(evidence), executionPayloadCommitment: nodeCommitment(crankerExecutionPayload(work.kind, verifiedPayload)), verificationType: evidence.verificationType, leaseId: work.nodeLease.leaseId, leaseVersion: 2, nodeId: work.nodeLease.owner, keyId: createHash("sha256").update(raw).digest("hex").slice(0, 24), signedAt: "2026-11-17T00:00:00Z" };
  attestation.signatureBase64 = sign(null, attestationMessage(attestation), keys.privateKey).toString("base64");
  const params = { work, owner: work.nodeLease.owner, expectedVersion: 2, status: "VERIFIED", evidence: { ...evidence, nodeAttestation: attestation } };
  assert.doesNotThrow(assertNodeVerificationAttestation.bind(null, dependencies, params));
  for (const terms of [{ target: permitKey(19) }, { amountBaseUnits: "1000001" }, { expiresAt: 2_000_000_001 }]) {
    const changedEvidence = { ...evidence, verifiedPayload: { ...verifiedPayload, senderFundingDepositPermit: signedPermitFixture(terms) } };
    const changedAttestation = { ...attestation, evidenceCommitment: nodeCommitment(changedEvidence) };
    changedAttestation.signatureBase64 = sign(null, attestationMessage(changedAttestation), keys.privateKey).toString("base64");
    assert.throws(assertNodeVerificationAttestation.bind(null, dependencies, { ...params, evidence: { ...changedEvidence, nodeAttestation: changedAttestation } }), /NODE_ATTESTATION_CONTEXT_MISMATCH/);
  }
}
