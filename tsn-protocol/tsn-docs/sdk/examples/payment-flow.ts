import {
  TsnHttpClient,
  assertTsnFundingReadiness,
  waitForTsnFundingReadiness,
  type CompleteTsnFundingRequest,
  type CreateIntentRequest,
  type PublicTsnMempoolIntent,
  type TsnFundingReadiness,
  type TsnFundingStatus,
  type getConnection,
} from "@trustlink/tsn-sdk";
import { prepareWalletCredit, approveFunding } from "./credit-deposit.js";

export type PreparedPayment = {
  request: CreateIntentRequest;
  node: TsnHttpClient;
  receiver: TsnHttpClient;
};
export type PaymentSession = PreparedPayment & { workId: string };
export type PaymentStatus = TsnFundingStatus & {
  kind: "AUTHORIZED_FUNDING";
  nodeDecisionReason: string | null;
  result: { signature: string | null; stage: string | null } | null;
  settlement: {
    operationId: string;
    status: string;
    nodeDecisionReason: string | null;
    result: { signature: string | null; stage: string | null } | null;
  } | null;
};

// Call after the sender reviews the recipient, amount, asset and fee.
export async function prepareWalletPayment(input: Parameters<typeof prepareWalletCredit>[0] & {
  receiverUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<PreparedPayment> {
  const receiverUrl = input.receiverUrl.replace(/\/$/, "");
  const node = new TsnHttpClient({ baseUrl: receiverUrl + "/node", fetchImpl: input.fetchImpl });
  const receiver = new TsnHttpClient({ baseUrl: receiverUrl, fetchImpl: input.fetchImpl });
  const prepared = await prepareWalletCredit(input);
  return { request: prepared.request, node, receiver };
}

// Retain the prepared request before sending so an uncertain response can retry it.
export async function submitPaymentIntent(prepared: PreparedPayment): Promise<PaymentSession> {
  const accepted = await prepared.node.postIntent<CreateIntentRequest, PublicTsnMempoolIntent>(prepared.request);
  return { ...prepared, workId: accepted.id };
}

export async function readPaymentWorkStatus(receiver: TsnHttpClient, workId: string): Promise<PaymentStatus> {
  const status = await receiver.get<PaymentStatus>(`/api/work-status/${encodeURIComponent(workId)}`);
  if (status.operationId !== workId || status.kind !== "AUTHORIZED_FUNDING") {
    throw new Error("Receiver returned status for different work");
  }
  return status;
}

export function readPaymentStatus(session: PaymentSession): Promise<PaymentStatus> {
  return readPaymentWorkStatus(session.receiver, session.workId);
}

// This waits for verification and reads preparation; it requests no signature.
export async function waitForPaymentReadiness(session: PaymentSession, signal?: AbortSignal): Promise<TsnFundingReadiness> {
  const status = await waitForTsnFundingReadiness({
    workId: session.workId,
    getStatus: () => readPaymentStatus(session),
    signal,
  });
  signal?.throwIfAborted();
  const input = {
    workId: session.workId,
    senderPubkey: session.request.senderWallet,
    authorizationSignature: session.request.senderAuthorizationSignature,
  };
  const response = await session.node.post<typeof input, TsnFundingReadiness>("/network/funding/readiness", input);
  signal?.throwIfAborted();
  const readiness = assertTsnFundingReadiness(response, session.request, session.workId);
  if (readiness.stateVersion !== status.stateVersion
      || readiness.authorizationPayloadCommitment !== status.fundingReadiness?.authorizationPayloadCommitment) {
    throw new Error("Funding readiness changed while the application was waiting");
  }
  return readiness;
}

// Invoke from the user's separate Approve funding action.
export async function preparePaymentFunding(input: {
  session: PaymentSession;
  readiness: TsnFundingReadiness;
  sender: Parameters<typeof approveFunding>[0]["sender"];
  signTransaction: Parameters<typeof approveFunding>[0]["signTransaction"];
}): Promise<CompleteTsnFundingRequest> {
  return approveFunding({
    request: input.session.request,
    workId: input.session.workId,
    readiness: input.readiness,
    sender: input.sender,
    signTransaction: input.signTransaction,
    readFundingBlockhashContext: async () => {
      const issued = await input.session.node.get<{
        recentBlockhash: string; lastValidBlockHeight: number; contextSlot: number;
      }>("/network/recent-blockhash");
      return {
        blockhash: issued.recentBlockhash,
        lastValidBlockHeight: issued.lastValidBlockHeight,
        contextSlot: issued.contextSlot,
      };
    },
  });
}

// Retain completion before sending; an uncertain result retries this exact body.
export async function submitPaymentFunding(session: PaymentSession, completion: CompleteTsnFundingRequest) {
  if (completion.workId !== session.workId) throw new Error("Funding completion ID mismatch");
  return session.node.post<CompleteTsnFundingRequest, {
    workId: string; stateVersion: number; status: string; fundingPhase: string;
  }>("/network/funding/complete", completion);
}

export async function isPaymentFinalized(
  connection: Pick<ReturnType<typeof getConnection>, "getSignatureStatuses">,
  status: PaymentStatus,
): Promise<boolean> {
  const fundingSignature = status.result?.signature;
  const creditSignature = status.settlement?.result?.signature;
  if (status.status !== "CONFIRMED" || status.settlement?.status !== "CONFIRMED"
      || !fundingSignature || !creditSignature || fundingSignature === creditSignature) {
    return false;
  }
  const { value: [funding, credit] } = await connection.getSignatureStatuses(
    [fundingSignature, creditSignature],
    { searchTransactionHistory: true },
  );
  return funding?.confirmationStatus === "finalized" && funding.err === null
    && credit?.confirmationStatus === "finalized" && credit.err === null;
}
