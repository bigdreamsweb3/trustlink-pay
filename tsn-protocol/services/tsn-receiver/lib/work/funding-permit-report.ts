import { FUNDING_PERMIT_CONFIRMED_STAGE, FUNDING_PERMIT_SIGNED_STAGE } from "../contracts/constants";
import type { ReceiverWork } from "../contracts/models";

export function fundingPermitReport(work: ReceiverWork, status: string, evidence: Record<string, unknown> | undefined): Record<string, unknown> {
  const checkpoint = work.result?.stage === FUNDING_PERMIT_SIGNED_STAGE ? work.result : null;
  if (status === "FAILED") {
    // Preserve the exact signed attempt while its outcome is still uncertain.
    return { ...checkpoint, ...(typeof evidence?.reason === "string" ? { reason: evidence.reason.slice(0, 512) } : {}) };
  }
  if (status !== "CONFIRMED" || !evidence || typeof evidence.signature !== "string"
      || !/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(evidence.signature)) {
    throw new Error("FUNDING_PERMIT_REPORT_INVALID");
  }
  if (evidence.stage === FUNDING_PERMIT_CONFIRMED_STAGE && checkpoint && checkpoint.signature === evidence.signature) {
    return { ...checkpoint, ...evidence, stage: evidence.stage };
  }
  throw new Error("FUNDING_PERMIT_REPORT_INVALID");
}
