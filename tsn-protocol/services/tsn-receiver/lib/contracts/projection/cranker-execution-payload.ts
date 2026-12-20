import type { WorkKind } from "../models";
import { allowlistedEntry } from "./allowlisted-entry";
import { readSenderFundingDepositPermit } from "../validation/sender-funding-deposit-permit";
import { tinDebitTransition } from "./tin-debit-transition";

/**
 * Apply current work-specific and nested transition/proof allowlists to verified execution data.
 * Input: the explicit typed parameters below. Output: The existing privacy-filtered Cranker payload.
 * Dependencies: named imports; no service/database initialization.
 * Errors: Missing or invalid funding permit fails closed.
 * Verification: existing Receiver contract/coordination/recovery fixtures; individual branch coverage is unmeasured.
 */
export function crankerExecutionPayload(kind: WorkKind, payload: Record<string, unknown>): Record<string, unknown> {
  if (kind === "TIN_DEBIT") return { tcapTinDebitTransition: tinDebitTransition(payload.tcapTinDebitTransition) };
  if (kind === "AUTHORIZED_FUNDING") {
    if (payload.senderFundingMode !== "tcap_funded_note_v1") throw new Error("FUNDED_NOTE_FUNDING_MODE_REQUIRED");
    readSenderFundingDepositPermit(payload.senderFundingDepositPermit);
    const transition = projectTcapCreditTransition(payload.tcapCreditTransition);
    if (transition.atomicDeposit !== true) throw new Error("ATOMIC_TCAP_DEPOSIT_REQUIRED");
    return { senderFundingMode: payload.senderFundingMode, senderFundingDepositPermit: payload.senderFundingDepositPermit,
      tcapCreditTransition: transition };
  }
  if (kind === "SETTLEMENT") throw new Error("SEPARATE_TIN_CREDIT_WORK_RETIRED");
  const allowed = kind === "TCAP_EPOCH_ACCOUNTING" ? new Set(["tcapEpochAccounting"])
    : kind === "TIN_OPERATION"
      ? new Set([
          "intentId", "intentType", "ownerPubkey", "ownerSignature", "ownerIntentHash", "ownerIntentMessage", "ownerSignatureMessageFormat", "expiry",
          "nonce", "lookupCommitment", "encryptedIdentityEnvelope", "encryptedTinRecovery", "encryptedMasterSeed", "encryptedMetadataHash",
          "routeVersion", "routeNonce", "tipRouteVersion",
          "gpruElgamalKeyVersion", "gpruElgamalPublicKey", "gpruElgamalKeyCommitment",
          "gpruBalanceScanKeyVersion", "gpruBalanceScanPublicKeyX", "gpruBalanceScanPublicKeyY",
          "policyCommitment",
        ])
      : new Set<string>();
  const filtered = Object.fromEntries(Object.entries(payload).filter(allowlistedEntry.bind(null, allowed)));
  for (const [coordinationKind,field] of [["TCAP_EPOCH_ACCOUNTING","tcapEpochAccounting"]]) {
    const value=filtered[field];
    if(kind!==coordinationKind || !value || typeof value!=="object" || Array.isArray(value))continue;
    const allowed=new Set(["assetEntry","reserveState","tcapConfig","accountingEpoch","total","proof"]);
    const projection=Object.fromEntries(Object.entries(value).filter(allowlistedEntry.bind(null, allowed)));
    if(projection.proof && typeof projection.proof==="object" && !Array.isArray(projection.proof)) {
      const fields=new Set(["publicInputs","proofA","proofB","proofC"]);
      projection.proof=Object.fromEntries(Object.entries(projection.proof).filter(allowlistedEntry.bind(null, fields)));
    }
    filtered[field]=projection;
  }
  return filtered;
}

function projectTcapCreditTransition(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("TCAP_CREDIT_TRANSITION_REQUIRED");
  const allowed = new Set([
    "commitmentRoot", "fundingRootAccount", "previousTcapRoot", "tcapRootSequence", "tokenId", "amountCommitment", "accountingEpoch", "nullifier",
    "validAfterSlot", "expiresAtSlot", "authorizationDigest", "proof", "memoPayload", "memoBodyPayload", "memoLedgerSlots",
    "memoDocument", "memoCommitment", "successorBalancePoint", "assetEntry", "tcapConfig", "reserveState",
    "atomicDeposit", "fundingBaseRoot", "fundingBaseCount",
  ]);
  const transition = value as Record<string, unknown>;
  const result = Object.fromEntries(Object.entries(transition).filter(allowlistedEntry.bind(null, allowed)));
  if (result.proof && typeof result.proof === "object" && !Array.isArray(result.proof)) {
    const fields = new Set(["publicInputs", "proofA", "proofB", "proofC", "actionKind", "tokenId", "amountCommitment", "authorizationCommitment"]);
    result.proof = Object.fromEntries(Object.entries(result.proof as Record<string, unknown>).filter(allowlistedEntry.bind(null, fields)));
  }
  return result;
}
