import { createPaymentAuthorization, buildPaymentAuthorizationIntentRequest } from "@trustlink/tsn-sdk/payment-authorization";
import { assertFundingNoteV1, buildCompleteTsnFundingRequest, createTsnFundingDepositPermit, type FundingNoteV1 } from "@trustlink/tsn-sdk";

// Pure preparation: no RPC, signing, submission, service start, or secret lookup.
export function prepareIntent(input: {
  paymentId: string;
  recipientTin: string;
  recipientOwnerHash: string;
  senderWallet: string;
  tokenMint: string;
  tokenDecimals: number;
  amount: string;
  fee: string;
  totalTokenRequiredUi: number;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  fundingNote: FundingNoteV1;
}) {
  // One note is retained through message authorization and later funding approval.
  const fundingNote = assertFundingNoteV1(input.fundingNote);
  const authorization = createPaymentAuthorization({
    senderWallet: input.senderWallet,
    senderIdentity: input.senderWallet,
    receiverIdentity: `tin:${input.recipientTin}`,
    tokenMintAddress: input.tokenMint,
    tokenDecimals: input.tokenDecimals,
    amount: input.amount,
    senderFeeAmount: input.fee,
    totalTokenRequiredUi: input.totalTokenRequiredUi,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    fundingMode: "tcap_funded_note_v1",
    fundingNoteCommitment: fundingNote.commitment,
  });
  return {
    authorization,
    // Submit the signed intent and retain the original note for funding approval.
    withWalletApproval(signatureBase64: string) {
      return buildPaymentAuthorizationIntentRequest({
        paymentId: input.paymentId,
        recipientHash: input.recipientOwnerHash,
        recipientTin: input.recipientTin,
        tokenMintAddress: input.tokenMint,
        tokenDecimals: input.tokenDecimals,
        senderWallet: input.senderWallet,
        senderAuthorizationMessage: authorization.message,
        senderAuthorizationSignature: signatureBase64,
        senderAuthorizationNonce: authorization.nonce,
        senderAuthorizationIssuedAt: authorization.issuedAt,
        senderAuthorizationExpiresAt: authorization.expiresAt,
        senderFeeAmount: input.fee,
        senderFundingMode: "tcap_funded_note_v1",
        fundingNote,
        amount: input.amount,
        source: "documentation-example",
      });
    },
  };
}

// Derive the exact permit message after owner-authenticated FUNDING_READY.
export function prepareFundingPermit(input: Parameters<typeof createTsnFundingDepositPermit>[0]) {
  return createTsnFundingDepositPermit(input);
}

// Attach the detached owner signature to the original funding work.
export function prepareFundingCompletion(input: Parameters<typeof buildCompleteTsnFundingRequest>[0]) {
  return buildCompleteTsnFundingRequest(input);
}
