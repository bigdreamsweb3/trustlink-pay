import { bytesToHex } from "@noble/hashes/utils";
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { parseTokenAmountToBaseUnits } from "./canonical-message.js";
import { tinDebitDecimalV1, tinDebitHexV1 } from "./gpru/tin-debit-opening.js";
import { createTinExitNonceV1, signTinExitApprovalV1, type TinExitApprovalV1 } from "./tin-exit-authorization.js";
import type { TinBalanceWallet } from "./tin-owner-balance.js";

const MAX_U64 = (1n << 64n) - 1n;

type TinExitTerms = { recipientWallet: string; tokenMintAddress: string; amount: string };
type TinExitReviewRequest = TinExitTerms & { source: "tin" };
export type TinExitReviewV1 = TinExitReviewRequest & {
  amountBaseUnits: string;
  decimals: number;
  tokenProgram: string;
  destinationTokenAccount: string;
  payoutAvailable: boolean;
};
export type TinExitReviewClientV1 = { review(request: TinExitReviewRequest): Promise<unknown> };

export type TinExitPreparedContextV1 = Omit<TinExitApprovalV1, "balance" | "blinding" | "nonce"> & {
  workId: string;
  ownerPublicKey: string;
};
export type TinExitOpeningV1 = Pick<TinExitApprovalV1, "balance" | "blinding" | "routeKeyCommitment" | "ownerSequence" | "previousMemoCommitment">;
export type TinExitSubmissionV1 = { workId: string; status: string; stateVersion: number };

/** A configured native exit executor, authenticated by the application transport. */
export type TinExitExecutorV1 = {
  /** Return `{payoutAvailable: false}` or `{payoutAvailable: true, context: TinExitPreparedContextV1}`. */
  prepare(request: TinExitReviewV1 & { workId: string; senderTin: string; ownerPublicKey: string }): Promise<unknown>;
  /** Submit the exact JSON `{workId, context, approval}` over private authenticated transport.
   * Here `context` is TinExitApprovalV1 and `approval` is the detached owner signature and key.
   * Resolve an existing exact work ID before checking expiry and reject reuse with a different body.
   */
  submit(requestJson: string): Promise<unknown>;
};

/** Keep this state in private application memory for one exit until it is reconciled. */
export type TinExitRetryStateV1 = {
  inFlight?: boolean;
  attempt?: Readonly<{
    intent: string;
    executor: TinExitExecutorV1;
    requestJson?: string;
    result?: TinExitSubmissionV1;
  }>;
};

export type SendTinExitV1Params = {
  review: TinExitReviewV1;
  senderTin: string;
  ownerWallet: TinBalanceWallet;
  expectedDeploymentCommitment: string;
  workId: string;
  executor: TinExitExecutorV1;
  /** Recover the authenticated sender opening locally, without sending its secrets to the review endpoint. */
  loadOpening(context: Readonly<TinExitPreparedContextV1>): Promise<TinExitOpeningV1>;
  retryState: TinExitRetryStateV1;
  signal?: AbortSignal;
};

function publicKey(value: unknown, label: string): PublicKey {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) || /[\r\n]/.test(value)) {
    throw new Error(`${label} must be a valid Solana address`);
  }
  const key = new PublicKey(value);
  if (key.equals(PublicKey.default) || key.toBase58() !== value) throw new Error(`${label} must be a valid Solana address`);
  return key;
}

function reviewRequest(input: TinExitTerms): TinExitReviewRequest {
  const recipientWallet = publicKey(typeof input.recipientWallet === "string" ? input.recipientWallet.trim() : null, "Recipient wallet").toBase58();
  const tokenMintAddress = publicKey(typeof input.tokenMintAddress === "string" ? input.tokenMintAddress.trim() : null, "Token mint").toBase58();
  const amount = typeof input.amount === "string" ? input.amount.trim() : "";
  if (amount.length > 64 || !/^[0-9]+(?:\.[0-9]+)?$/.test(amount) || !/[1-9]/.test(amount)) {
    throw new Error("TIN exit amount must be a positive plain decimal");
  }
  return { source: "tin", recipientWallet, tokenMintAddress, amount };
}

function validateReview(request: TinExitReviewRequest, value: unknown): TinExitReviewV1 {
  const data = value as Partial<TinExitReviewV1> | null;
  if (!data || data.source !== request.source || data.recipientWallet !== request.recipientWallet
      || data.tokenMintAddress !== request.tokenMintAddress || data.amount !== request.amount
      || typeof data.decimals !== "number" || typeof data.payoutAvailable !== "boolean") {
    throw new Error("TIN exit review does not match the request");
  }
  const amountBaseUnits = parseTokenAmountToBaseUnits(request.amount, data.decimals).toString();
  if (data.amountBaseUnits !== amountBaseUnits) throw new Error("TIN exit review amount does not match the request");
  const tokenProgram = publicKey(data.tokenProgram, "Token program");
  if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new Error("TIN exit review uses an unsupported token program");
  }
  const destination = getAssociatedTokenAddressSync(
    new PublicKey(request.tokenMintAddress), new PublicKey(request.recipientWallet), true, tokenProgram,
  ).toBase58();
  if (data.destinationTokenAccount !== destination) throw new Error("TIN exit review uses a noncanonical destination token account");
  return { ...request, tokenProgram: tokenProgram.toBase58(), decimals: data.decimals, amountBaseUnits,
    destinationTokenAccount: destination, payoutAvailable: data.payoutAvailable };
}

/** Validate a public payout preview. This call only sends the payout terms and requests no signature. */
export async function reviewTinExitV1(params: TinExitTerms & { client: TinExitReviewClientV1 }): Promise<TinExitReviewV1> {
  const request = reviewRequest(params);
  const response = await params.client.review({ ...request });
  return validateReview(request, response);
}

function preparedContext(value: unknown, expected: {
  review: TinExitReviewV1; workId: string; senderTin: string; ownerPublicKey: string; deployment: string;
}): TinExitPreparedContextV1 {
  const result = value as { payoutAvailable?: boolean; context?: TinExitPreparedContextV1 } | null;
  if (result?.payoutAvailable !== true) throw new Error("TIN exit payout is unavailable");
  const context = result.context;
  const { review } = expected;
  if (!context || context.workId !== expected.workId || context.senderTin !== expected.senderTin
      || context.ownerPublicKey !== expected.ownerPublicKey || context.deploymentCommitment !== expected.deployment
      || context.destinationOwner !== review.recipientWallet || context.destinationTokenAccount !== review.destinationTokenAccount
      || context.tokenMintAddress !== review.tokenMintAddress || context.tokenProgram !== review.tokenProgram
      || context.tokenDecimals !== review.decimals || context.amountBaseUnits !== review.amountBaseUnits
      || !Number.isInteger(context.tokenId) || context.tokenId <= 0 || context.tokenId > 0xffff_ffff) {
    throw new Error("TIN exit execution context does not match the reviewed payout");
  }
  tinDebitHexV1(context.routeKeyCommitment, "Sender route key commitment", false, true);
  tinDebitHexV1(context.previousMemoCommitment, "Predecessor Memo commitment", true, true);
  tinDebitDecimalV1(context.ownerSequence, "Sender head sequence", MAX_U64, true);
  const start = tinDebitDecimalV1(context.validAfterSlot, "Exit valid-after slot", MAX_U64);
  const end = tinDebitDecimalV1(context.expiresAtSlot, "Exit expiry slot", MAX_U64);
  const expires = tinDebitDecimalV1(context.expiresAt, "Exit expiry", MAX_U64, true);
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (end < start || end - start > 2000n || expires <= now || expires - now > 240n) {
    throw new Error("TIN exit execution context has an invalid expiry");
  }
  return {
    workId: context.workId, ownerPublicKey: context.ownerPublicKey, senderTin: context.senderTin,
    routeKeyCommitment: context.routeKeyCommitment, tokenId: context.tokenId, tokenMintAddress: context.tokenMintAddress,
    tokenProgram: context.tokenProgram, tokenDecimals: context.tokenDecimals, amountBaseUnits: context.amountBaseUnits,
    destinationOwner: context.destinationOwner, destinationTokenAccount: context.destinationTokenAccount,
    ownerSequence: context.ownerSequence, previousMemoCommitment: context.previousMemoCommitment,
    deploymentCommitment: context.deploymentCommitment, validAfterSlot: context.validAfterSlot,
    expiresAtSlot: context.expiresAtSlot, expiresAt: context.expiresAt,
  };
}

/** Submit one owner-approved native exit. Retry the same work and state after an uncertain response. */
export async function sendTinExitV1(params: SendTinExitV1Params): Promise<TinExitSubmissionV1> {
  const { workId, senderTin, ownerWallet, executor, retryState, signal } = params;
  if (retryState.inFlight) throw new Error("TIN exit is already being prepared or submitted");
  retryState.inFlight = true;
  try {
    const review = validateReview(reviewRequest(params.review), params.review);
    if (!review.payoutAvailable) throw new Error("TIN exit payout is unavailable");
    if (typeof workId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(workId) || /[\r\n]/.test(workId)
        || typeof senderTin !== "string" || senderTin.length !== 10 || !/^[0-9]{10}$/.test(senderTin)) {
      throw new Error("TIN exit work ID or sender TIN is invalid");
    }
    const deployment = tinDebitHexV1(params.expectedDeploymentCommitment, "Exit deployment commitment", true, true);
    const ownerKey = () => bytesToHex(publicKey(typeof ownerWallet.publicKey === "string" ? ownerWallet.publicKey : ownerWallet.publicKey.toBase58(), "Owner wallet").toBytes());
    const ownerPublicKey = ownerKey();
    const intent = JSON.stringify([workId, senderTin, ownerPublicKey, deployment, review]);
    let attempt = retryState.attempt;
    if (attempt && (attempt.intent !== intent || attempt.executor !== executor)) {
      throw new Error("TIN exit is pending. Check the original work before changing the payout, wallet, or executor");
    }
    if (attempt?.result) return attempt.result;
    signal?.throwIfAborted();

    if (!attempt) {
      const ready = await executor.prepare({ ...review, workId, senderTin, ownerPublicKey });
      const context = preparedContext(ready, { review, workId, senderTin, ownerPublicKey, deployment });
      if (ownerKey() !== ownerPublicKey) throw new Error("The connected wallet changed during TIN exit preparation");
      signal?.throwIfAborted();
      const { workId: preparedWorkId, ownerPublicKey: preparedOwner, ...approvalFields } = context;
      const opening = await params.loadOpening(Object.freeze({ ...context }));
      signal?.throwIfAborted();
      if (ownerKey() !== preparedOwner) throw new Error("The connected wallet changed during TIN exit preparation");
      if (!opening || opening.routeKeyCommitment !== approvalFields.routeKeyCommitment || opening.ownerSequence !== approvalFields.ownerSequence
          || opening.previousMemoCommitment !== approvalFields.previousMemoCommitment) {
        throw new Error("The recovered opening does not match the prepared TIN exit head");
      }
      const signedContext: TinExitApprovalV1 = { ...approvalFields, balance: opening.balance, blinding: opening.blinding, nonce: createTinExitNonceV1() };
      const approval = await signTinExitApprovalV1(signedContext, ownerWallet);
      signal?.throwIfAborted();
      if (ownerKey() !== ownerPublicKey || approval.ownerPublicKey !== ownerPublicKey) {
        throw new Error("The connected wallet changed during TIN exit approval");
      }
      attempt = Object.freeze({ intent, executor, requestJson: JSON.stringify({ workId: preparedWorkId, context: signedContext, approval }) });
      retryState.attempt = attempt;
    }

    if (!attempt.requestJson) throw new Error("TIN exit recovery requires the original signed attempt");
    let value: Partial<TinExitSubmissionV1> | null;
    try {
      value = await executor.submit(attempt.requestJson) as Partial<TinExitSubmissionV1> | null;
    } catch {
      throw new Error("TIN exit submission outcome is unavailable. Check the same work ID");
    }
    if (!value || value.workId !== workId || typeof value.status !== "string" || !value.status
        || typeof value.stateVersion !== "number" || !Number.isSafeInteger(value.stateVersion) || value.stateVersion <= 0) {
      throw new Error("TIN exit submission outcome is unavailable. Check the same work ID");
    }
    const result = Object.freeze({ workId, status: value.status, stateVersion: value.stateVersion });
    retryState.attempt = Object.freeze({ intent, executor, result });
    return result;
  } finally {
    delete retryState.inFlight;
  }
}
