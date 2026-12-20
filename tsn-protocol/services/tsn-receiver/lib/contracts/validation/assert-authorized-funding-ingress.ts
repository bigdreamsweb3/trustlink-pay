import { assertPaymentAuthorizationPayload } from "./assert-payment-authorization-payload";
import { readSenderFundingDepositPermit } from "./sender-funding-deposit-permit";

/** Bind the detached funding approval to the wallet, mint and funded note from the original intent. */
export function assertAuthorizedFundingIngress(payload: Record<string, unknown>) {
  assertPaymentAuthorizationPayload(payload);
  const permit = readSenderFundingDepositPermit(payload.senderFundingDepositPermit);
  if (permit.terms.owner !== payload.senderWallet || permit.terms.mint !== payload.tokenMintAddress
      || permit.terms.fundingNoteCommitment !== String((payload.fundingNote as Record<string, unknown>).commitment).toLowerCase()) {
    throw new Error("FUNDING_PERMIT_AUTHORIZATION_MISMATCH");
  }
  return permit;
}
