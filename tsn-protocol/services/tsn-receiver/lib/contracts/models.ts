/** Sender-authorized funding and native work. */
export type WorkKind = "AUTHORIZED_FUNDING" | "SETTLEMENT" | "TIN_DEBIT" | "TIN_OPERATION" | "TCAP_EPOCH_ACCOUNTING";

export type WorkStatus =
  | "RECEIVED"
  | "NODE_VERIFYING"
  | "VERIFIED"
  | "REJECTED"
  | "CRANKER_LEASED"
  | "SUBMITTED"
  | "CONFIRMED"
  | "FAILED";

export type ReceiverWork = {
  id: string;
  kind: WorkKind;
  status: WorkStatus;
  stateVersion: number;
  payloadCommitment: string;
  payload: Record<string, unknown>;
  receivedAt: string;
  updatedAt: string;
  nodeLease?: { owner: string; expiresAt: string; leaseId?: string; version?: number } | null;
  crankerLease?: { owner: string; expiresAt: string; leaseId?: string; version?: number } | null;
  verification?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  authorization?: Record<string, unknown> | null;
  fundingPhase?: "SIGNED_PERMIT";
  fundingPermit?: { digest: string; commitment: string };
  fundingSubmissionLease?: { owner: string; version: number };
  deferredUntil?: string;
  retryHistory?: Record<string, unknown>[];
  nonExecutionResolution?: Record<string, unknown>;
  nonExecutionHistory?: Record<string, unknown>[];
};

export type PayloadDelta = {
  addedFields: Record<string, unknown>;
  changedFields: Record<string, unknown>;
  removedFields: string[];
};

/** Issuing bank context for the exact owner-signed funding transaction. */
export type SenderFundingBlockhashContext = {
  blockhash: string;
  lastValidBlockHeight: number;
  contextSlot: number;
};

/** Native clock and entropy port used by work creation; defaults preserve the public facade. */
export type WorkCreationDependencies = {
  clock: new () => Date;
  randomUUID: () => string;
};
