import {
  buildCreateIntentRequest,
  type CreateIntentRequest,
} from "./contracts.js";
import type { TsnMempool } from "./mempool.js";
import {
  createSenderPaymentAuthorizationMessage,
} from "./payment-authorization.js";
import { verifySenderPaymentAuthorization } from "./payment-authorization-server.js";
import type { FundingNoteV1 } from "./gpru/funding-note.js";

export type TsnSenderBalance = {
  balance: number;
  symbol?: string | null;
};

export async function verifyAuthorizedTsnPaymentRequest(params: {
  fundingNoteCommitment: string;
  senderWallet: string;
  senderIdentity: string;
  receiverIdentity: string;
  tokenMintAddress: string;
  tokenDecimals: number;
  amount: string | number;
  senderFeeAmount: number;
  totalTokenRequiredUi: number;
  issuedAt: string;
  nonce?: string;
  expiresAt?: string;
  signatureBase64: string;
  maxAgeMs?: number;
  getSenderTokenBalance?: (params: {
    senderWallet: string;
    tokenMintAddress: string;
  }) => Promise<TsnSenderBalance>;
}) {
  const maxAgeMs = params.maxAgeMs ?? 5 * 60 * 1000;
  const issuedAtMs = Date.parse(params.issuedAt);
  if (!Number.isFinite(issuedAtMs) || Math.abs(Date.now() - issuedAtMs) > maxAgeMs) {
    throw new Error("Sender wallet authorization expired. Please review and sign again.");
  }

  const message = createSenderPaymentAuthorizationMessage({
    fundingNoteCommitment: params.fundingNoteCommitment,
    senderWallet: params.senderWallet,
    senderIdentity: params.senderIdentity,
    receiverIdentity: params.receiverIdentity,
    tokenMintAddress: params.tokenMintAddress,
    tokenDecimals: params.tokenDecimals,
    amount: params.amount,
    senderFeeAmount: params.senderFeeAmount,
    totalTokenRequiredUi: params.totalTokenRequiredUi,
    nonce: params.nonce,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
  });

  const valid = await verifySenderPaymentAuthorization({
    senderWallet: params.senderWallet,
    signatureBase64: params.signatureBase64,
    message,
  });
  if (!valid) {
    throw new Error("Sender wallet authorization signature is invalid");
  }

  if (params.getSenderTokenBalance) {
    const senderToken = await params.getSenderTokenBalance({
      senderWallet: params.senderWallet,
      tokenMintAddress: params.tokenMintAddress,
    });
    if (senderToken.balance < params.totalTokenRequiredUi) {
      throw new Error(
        `Insufficient ${senderToken.symbol ?? "token"} balance. Required ${params.totalTokenRequiredUi}, available ${senderToken.balance}.`,
      );
    }
  }

  return { message };
}

export async function createTsnPaymentMempoolJobs(params: {
  mempool: TsnMempool;
  paymentId: string;
  recipientHash: string;
  recipientTin: string;
  tokenMintAddress: string;
  amount: number;
  senderWallet: string;
  senderAuthorizationMessage: string;
  senderAuthorizationSignature: string;
  senderAuthorizationNonce: string;
  senderFundingMode: "tcap_funded_note_v1";
  fundingNote: FundingNoteV1;
  senderAuthorizationIssuedAt?: string | null;
  senderAuthorizationExpiresAt?: string | null;
  senderFeeAmount?: number | null;
  recipientAmount?: number;
  source?: string;
}) {
  const requests = prepareTsnPaymentMempoolJobRequests(params);
  const intent = await params.mempool.postIntent(requests.intentRequest);
  return {
    ...requests,
    intent,
  };
}

export function prepareTsnPaymentMempoolJobRequests(params: {
  paymentId: string;
  recipientHash: string;
  recipientTin: string;
  tokenMintAddress: string;
  amount: number;
  senderWallet: string;
  senderAuthorizationMessage: string;
  senderAuthorizationSignature: string;
  senderAuthorizationNonce: string;
  senderFundingMode: "tcap_funded_note_v1";
  fundingNote: FundingNoteV1;
  senderAuthorizationIssuedAt?: string | null;
  senderAuthorizationExpiresAt?: string | null;
  senderFeeAmount?: number | null;
  recipientAmount?: number;
  source?: string;
}) {
  if ("senderFundingDepositPermit" in params || "senderSignedFundingTransaction" in params || "senderFundingDepositTxB64" in params || "senderFundingBlockhashContext" in params) {
    throw new Error("TSN_INITIAL_INTENT_REQUIRES_MESSAGE_AUTHORIZATION_ONLY");
  }
  const intentRequest = {
    ...buildCreateIntentRequest({
      paymentId: params.paymentId,
      recipientHash: params.recipientHash,
      recipientTin: params.recipientTin,
      tokenMintAddress: params.tokenMintAddress,
      amount: params.amount,
      senderWallet: params.senderWallet,
      senderAuthorizationMessage: params.senderAuthorizationMessage,
      senderAuthorizationSignature: params.senderAuthorizationSignature,
      senderAuthorizationNonce: params.senderAuthorizationNonce,
      senderAuthorizationIssuedAt: params.senderAuthorizationIssuedAt,
      senderAuthorizationExpiresAt: params.senderAuthorizationExpiresAt,
      senderFeeAmount: params.senderFeeAmount,
      senderFundingMode: params.senderFundingMode,
      fundingNote: params.fundingNote,
      source: params.source,
    }),
    ...(params.recipientAmount == null ? {} : { recipientAmount: params.recipientAmount }),
  } as CreateIntentRequest;

  return { intentRequest };
}
