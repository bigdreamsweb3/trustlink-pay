import { TsnHttpClient } from "@trustlink/tsn-sdk/client";
import { sendTinDebitV1, type SendTinDebitV1Params, type TinDebitRetryStateV1 } from "@trustlink/tsn-sdk/tin-debit";
import type { LoadTinOwnerBalanceV1Params } from "@trustlink/tsn-sdk/tin-owner-balance";

export type TinDebitAttempt = {
  paymentId: string;
  retryState: TinDebitRetryStateV1;
};

export type TinDebitStatus = {
  operationId: string;
  kind: "TIN_DEBIT";
  status: string;
  safeToReplace: boolean;
  result: { signature: string | null; stage: string | null } | null;
};

export type SubmitTinDebitInput = LoadTinOwnerBalanceV1Params & {
  attempt: TinDebitAttempt;
  receiverUrl: string;
  fetchImpl?: typeof fetch;
  recipient: {
    tin: string;
    displayName: string;
    displayNameSource: SendTinDebitV1Params["recipientDisplayNameSource"];
    verifiedCredentials: SendTinDebitV1Params["recipientVerifiedCredentials"];
  };
  tokenMintAddress: string;
  amount: string;
};

// Create the attempt once in the application, before submission can fail.
export async function submitTinDebit(input: SubmitTinDebitInput) {
  const { attempt, receiverUrl, fetchImpl, recipient, ...ownerAndAmount } = input;
  const debitClient = new TsnHttpClient({
    baseUrl: receiverUrl.replace(/\/$/, "") + "/node",
    fetchImpl,
  });

  return sendTinDebitV1({
    ...ownerAndAmount,
    paymentId: attempt.paymentId,
    retryState: attempt.retryState,
    recipientTin: recipient.tin,
    recipientDisplayName: recipient.displayName,
    recipientDisplayNameSource: recipient.displayNameSource,
    recipientVerifiedCredentials: recipient.verifiedCredentials,
    debitClient,
  });
}

export async function readTinDebitStatus(input: {
  receiverUrl: string;
  paymentId: string;
  fetchImpl?: typeof fetch;
}): Promise<TinDebitStatus> {
  const receiver = new TsnHttpClient({ baseUrl: input.receiverUrl, fetchImpl: input.fetchImpl });
  const work = await receiver.get<TinDebitStatus>("/api/work-status/" + encodeURIComponent(input.paymentId));
  if (work.operationId !== input.paymentId || work.kind !== "TIN_DEBIT") {
    throw new Error("TIN-Debit status does not match the original attempt.");
  }
  return work;
}
