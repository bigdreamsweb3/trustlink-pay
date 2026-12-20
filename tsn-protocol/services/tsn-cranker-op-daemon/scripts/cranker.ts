import dotenv from "dotenv";
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import nacl from "tweetnacl";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createKeyPairTransactionSigner,
} from "@dbrix/solana";
import {
  Connection,
  ComputeBudgetProgram,
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  tsnFetchMotherEscrowOnChain,
  getTsnCrankerPda,
} from "../../../sdks/tsn-sdk/src/blockchain/solana-tsn.js";
import {
  buildTsnTinCreditV1Instruction,
  buildTcapAccountCreditEpochV1Instruction,
  GPRU_PROGRAM_ID,
  GPRU_TCAP_PROGRAM_ID as TCAP_PROGRAM_ID,
} from "../../../sdks/tsn-sdk/src/tcap-gpru-credit.js";
import { buildTcapDepositPermitInstructions } from "../../../sdks/tsn-sdk/src/tcap-deposit-permit.js";
import { resolveSolanaRpcUrls } from "../../../sdks/tsn-sdk/src/rpc.js";
import { createDbrixSettlementMemoInstruction } from "../src/dbrix/settlement-memo.js";
import { sendSettlementV1 } from "../src/dbrix/settlement-transport.js";
import { createMotherNodeTransactionSigner } from "../src/dbrix/mother-node-signer.js";
import { ConfirmedReceiptReportPending, RetryableConfirmedReportError, confirmedReportAvailabilityError, sendConfirmedWorkReport } from "../src/receiver/confirmed-report.js";
import { FUNDING_WORK_KINDS, NATIVE_WORK_KINDS, runCrankerWorkLoop } from "../src/receiver/work-loop.js";
import { createCrankerWakeGate } from "../src/receiver/wake-gate.js";
import { createCrankerLeaseGate } from "../src/receiver/lease-gate.js";
import { nativeConflictReason, nativeSigningAvailabilityReason, nativeWorkRetryReason } from "../src/receiver/native-retry.js";
import { assertFundingRoot } from "../src/dbrix/funding-root.js";
import { buildPublicTinDebitInstructionsV1 } from "../src/dbrix/tin-debit-transition.js";
import { findTcapDepositPermitRedemption, readSignedTcapDepositPermit } from "../../../sdks/tsn-sdk/src/tcap-deposit-permit.js";
import {
  getTinsGlobalStatePda,
  getTipRouteMerkleRootV1Pda,
  getTinV1CreationStagingPda,
  getTinV1OwnerRecoveryPda,
  serializeTinV1CreationStageParams,
  serializeTinV1CreationChunkParams,
  serializeTinV1CreationFinalizeParams,
  serializeTinV1CreationParams,
} from "../../../sdks/tsn-sdk/src/tins.js";

// Read local overrides first, then shared defaults. Inherited process
// variables keep precedence; RPC errors never select another endpoint.
dotenv.config({ path: resolve(process.cwd(), ".env.local") });
dotenv.config({ path: resolve(process.cwd(), ".env") });

type Work = {
  id: string;
  kind: "AUTHORIZED_FUNDING" | "TIN_OPERATION" | "TCAP_EPOCH_ACCOUNTING" | "TIN_DEBIT";
  stateVersion: number;
  status: string;
  payloadCommitment: string;
  verification?: {
    verificationType?: string | null;
    verifiedPayload?: Record<string, unknown>;
    nodeAttestation?: Record<string, unknown> | null;
  } | null;
  authorization?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  fundingPermit?: { digest?: string; commitment?: string } | null;
  crankerLease?: { leaseId?: string; expiresAt?: string; version?: number } | null;
};

type ReceiverSession = {
  receiverUrl: string;
  publicKey: string;
  sessionId: string;
  token: string;
  expiresAtMs: number;
  lastUsedAtMs: number;
  nextCounter: number;
};

const RECEIVER_SESSION_IDLE_REAUTH_MS = 5 * 60_000;
const receiverSessions: Record<"FUNDING" | "NATIVE", ReceiverSession | null> = { FUNDING: null, NATIVE: null };

const NODE_ATTESTATION_FIELDS = [
  "version", "workId", "workKind", "decision", "inputPayloadCommitment",
  "evidenceCommitment", "executionPayloadCommitment", "verificationType", "leaseId", "leaseVersion",
  "nodeId", "keyId", "signedAt",
] as const;
const TIN_V1_REGISTRY_SCHEMA_VERSION = 1;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function auditTcapCreditTransition(value: Record<string, unknown>): Record<string, unknown> {
  const allowed = new Set([
    "commitmentRoot", "fundingRootAccount", "previousTcapRoot", "tcapRootSequence", "tokenId", "amountCommitment", "accountingEpoch", "nullifier",
    "validAfterSlot", "expiresAtSlot", "authorizationDigest", "proof", "memoPayload", "memoBodyPayload", "memoLedgerSlots",
    "memoDocument", "memoCommitment", "successorBalancePoint", "assetEntry", "tcapConfig", "reserveState",
    "atomicDeposit", "fundingBaseRoot", "fundingBaseCount",
  ]);
  const result = Object.fromEntries(Object.entries(value).filter(([name]) => allowed.has(name)));
  if (result.proof && typeof result.proof === "object" && !Array.isArray(result.proof)) {
    const proofFields = new Set(["publicInputs", "proofA", "proofB", "proofC", "actionKind", "tokenId", "amountCommitment", "authorizationCommitment"]);
    result.proof = Object.fromEntries(Object.entries(result.proof as Record<string, unknown>).filter(([name]) => proofFields.has(name)));
  }
  return result;
}

function sameTcapCreditTransition(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return stableJson(auditTcapCreditTransition(left)) === stableJson(auditTcapCreditTransition(right));
}

function verifyNodeAttestation(work: Work) {
  const attestation = work.verification?.nodeAttestation;
  const encodedPublicKey = process.env.TSN_NODE_VERIFICATION_PUBLIC_KEY?.trim();
  if (!attestation || !encodedPublicKey) {
    throw new Error("Node verification receipt or pinned public key is missing");
  }
  let publicKeyBytes: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(encodedPublicKey)) publicKeyBytes = Buffer.from(encodedPublicKey, "hex");
  else {
    publicKeyBytes = Buffer.from(encodedPublicKey, "base64");
    if (publicKeyBytes.length !== 32 || publicKeyBytes.toString("base64").replace(/=+$/, "") !== encodedPublicKey.replace(/=+$/, "")) {
      throw new Error("Pinned Node verification public key is invalid");
    }
  }
  const keyId = createHash("sha256").update(publicKeyBytes).digest("hex").slice(0, 24);
  const expected = {
    version: 1,
    algorithm: "Ed25519",
    workId: work.id,
    workKind: work.kind,
    decision: "VERIFIED",
    inputPayloadCommitment: work.payloadCommitment,
    verificationType: work.verification?.verificationType ?? "",
    keyId,
  };
  for (const [field, value] of Object.entries(expected)) {
    if (attestation[field] !== value) throw new Error(`Node verification receipt context mismatch: ${field}`);
  }
  const verifiedPayload = work.verification?.verifiedPayload ?? {};
  const attestedFields: Record<Work["kind"], readonly string[]> = {
    AUTHORIZED_FUNDING: ["senderFundingDepositPermit", "senderFundingMode", "tcapCreditTransition"],
    TIN_DEBIT: ["tcapTinDebitTransition"],
    TCAP_EPOCH_ACCOUNTING: ["tcapEpochAccounting"],
    TIN_OPERATION: [
      "intentId", "intentType", "ownerPubkey", "ownerSignature", "ownerIntentHash",
      "ownerIntentMessage", "ownerSignatureMessageFormat", "expiry", "nonce", "lookupCommitment",
      "encryptedIdentityEnvelope", "encryptedTinRecovery", "encryptedMasterSeed", "encryptedMetadataHash",
      "routeVersion", "routeNonce", "tipRouteVersion",
      "gpruElgamalKeyVersion", "gpruElgamalPublicKey", "gpruElgamalKeyCommitment",
      "gpruBalanceScanKeyVersion", "gpruBalanceScanPublicKeyX", "gpruBalanceScanPublicKeyY",
      "policyCommitment",
    ],
  };
  const executionPayload = Object.fromEntries(
    attestedFields[work.kind].filter((field) => field in verifiedPayload).map((field) => [field, verifiedPayload[field]]),
  );
  if (executionPayload.tcapCreditTransition && typeof executionPayload.tcapCreditTransition === "object") {
    const transition = executionPayload.tcapCreditTransition as Record<string, unknown>;
    const fields = new Set([
      "commitmentRoot", "fundingRootAccount", "previousTcapRoot", "tcapRootSequence", "tokenId", "amountCommitment", "accountingEpoch", "nullifier",
      "validAfterSlot", "expiresAtSlot", "authorizationDigest", "proof", "memoPayload", "memoBodyPayload", "memoLedgerSlots",
      "memoDocument", "memoCommitment", "successorBalancePoint", "assetEntry", "tcapConfig", "reserveState",
      "atomicDeposit", "fundingBaseRoot", "fundingBaseCount",
    ]);
    executionPayload.tcapCreditTransition = Object.fromEntries(Object.entries(transition).filter(([name]) => fields.has(name)));
    const proof = (executionPayload.tcapCreditTransition as Record<string, unknown>).proof;
    if (proof && typeof proof === "object" && !Array.isArray(proof)) {
      const proofFields = new Set(["publicInputs", "proofA", "proofB", "proofC", "actionKind", "tokenId", "amountCommitment", "authorizationCommitment"]);
      (executionPayload.tcapCreditTransition as Record<string, unknown>).proof = Object.fromEntries(
        Object.entries(proof as Record<string, unknown>).filter(([name]) => proofFields.has(name)),
      );
    }
  }
  const executionPayloadCommitment = createHash("sha256").update(stableJson(executionPayload)).digest("hex");
  if (attestation.executionPayloadCommitment !== executionPayloadCommitment) {
    throw new Error("Node verification receipt does not match the Cranker execution payload");
  }
  const values = NODE_ATTESTATION_FIELDS.map((field) => String(attestation[field] ?? ""));
  if (values.some((value) => value.includes("\n") || value.includes("\r"))) throw new Error("Node verification receipt has an invalid field");
  const message = Buffer.from(`TSN_NODE_VERIFICATION_V1\n${values.join("\n")}`, "utf8");
  const signature = Buffer.from(String(attestation.signatureBase64 ?? ""), "base64");
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKeyBytes]),
    format: "der",
    type: "spki",
  });
  if (
    signature.length !== 64
    || signature.toString("base64").replace(/=+$/, "") !== String(attestation.signatureBase64).replace(/=+$/, "")
    || !verifySignature(null, message, publicKey, signature)
  ) {
    throw new Error("Node verification receipt signature is invalid");
  }
}

function crankerLog(message: string) {
  console.log(`[${new Date().toISOString()}] [tsn-cranker] ${message}`);
}

function bs58Encode(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = `1${encoded}`;
  }
  return encoded || "1";
}

async function confirmSignatureViaRpc(connection: Connection, signature: string, label: string, timeoutMs = 90_000,
  commitment: "confirmed" | "finalized" = "confirmed") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = response.value[0];
    if (status?.err) throw new Error(`${label} transaction failed on chain: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "finalized" || (commitment === "confirmed" && status?.confirmationStatus === "confirmed")) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`${label} was not confirmed within ${timeoutMs}ms; signature=${signature}`);
}

let activeReceiverUrl: string | null = null;
const receiver = () => activeReceiverUrl ?? (
  process.env.TSN_RECEIVER_URL || "https://tsn-receiver-kappa.vercel.app"
).replace(/\/$/, "");

async function selectReceiver() {
  const localUrl = (process.env.TSN_LOCAL_RECEIVER_URL || "http://127.0.0.1:8010")
    .trim().replace(/\/$/, "");
  const fallbackUrl = (process.env.TSN_RECEIVER_URL || "https://tsn-receiver-kappa.vercel.app")
    .trim().replace(/\/$/, "");
  let localFailure = "unavailable";
  // Next's local Receiver can take longer than a short health probe while its
  // file-backed store initializes. Retry it before considering hosted mode.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${localUrl}/api/health`, {
        signal: AbortSignal.timeout(5_000),
        headers: { accept: "application/json" },
      });
      const health = response.ok ? await response.json() as Record<string, unknown> : null;
      if (health?.service === "TSN_RECEIVER" && health.status === "READY") {
        activeReceiverUrl = localUrl;
        console.log(`[tsn-cranker] Receiver selected=local url=${displayRpcEndpoint(localUrl)} storage=${String(health.storage ?? "unknown")}`);
        return activeReceiverUrl;
      }
      localFailure = `health=${String(health?.status ?? response.status)}`;
    } catch (error) {
      localFailure = error instanceof Error ? error.name : "unavailable";
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // Never move local work to a different Receiver's store implicitly. Hosted
  // selection must be explicitly enabled by the operator.
  if (process.env.TSN_ALLOW_HOSTED_RECEIVER_FALLBACK !== "true") {
    throw new Error(`Local Receiver ${displayRpcEndpoint(localUrl)} is not ready after 3 checks (${localFailure}); hosted fallback is disabled`);
  }
  activeReceiverUrl = fallbackUrl;
  console.log(`[tsn-cranker] Local Receiver unavailable (${localFailure}); explicitly enabled hosted fallback selected=${displayRpcEndpoint(fallbackUrl)}`);
  return activeReceiverUrl;
}
const displayRpcEndpoint = (value: string) => {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return "configured RPC endpoint";
  }
};

function createSolanaConnection(rpcUrl: string) {
  const configuredWsUrl = process.env.TSN_RPC_WS_URL?.trim();
  let wsEndpoint = configuredWsUrl;
  if (!wsEndpoint) {
    const endpoint = new URL(rpcUrl);
    endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
    // The TSN gateway serves PubSub on its HTTP port at /ws. Without an
    // explicit endpoint web3.js assumes Solana's adjacent WS port (+1).
    if (endpoint.pathname === "/" || endpoint.pathname === "") {
      endpoint.pathname = process.env.TSN_RPC_GATEWAY_WS_PATH?.trim() || "/ws";
    }
    wsEndpoint = endpoint.toString();
  }
  return new Connection(rpcUrl, {
    commitment: "confirmed",
    wsEndpoint,
  });
}

async function resolveWorkingSolanaRpcUrl() {
  const candidates = resolveSolanaRpcUrls({ frontendSafe: false });
  const failures: string[] = [];
  for (const rpcUrl of candidates) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      let check = "getVersion";
      try {
        const connection = createSolanaConnection(rpcUrl);
        await connection.getVersion();
        check = "Mother Escrow account read";
        const mother = await tsnFetchMotherEscrowOnChain(rpcUrl);
        if (!mother?.valid) {
          const detail = mother && "reason" in mother ? ` (${mother.reason})` : "";
          throw new Error(`Mother Escrow is missing or invalid${detail}`);
        }
        console.log(`[tsn-cranker] Solana RPC ready=${displayRpcEndpoint(rpcUrl)}`);
        return { rpcUrl, mother };
      } catch (error) {
        const parts: string[] = [];
        let current: unknown = error;
        for (let depth = 0; current && depth < 3; depth += 1) {
          if (current instanceof Error) {
            const code = "code" in current && typeof current.code === "string" ? ` ${current.code}` : "";
            parts.push(`${current.name}${code}: ${current.message}`);
            current = current.cause;
          } else {
            parts.push(String(current));
            break;
          }
        }
        const safeReason = (parts.join(" <- ") || "request failed")
          .replace(/https?:\/\/[^\s]+/gi, "[RPC URL]")
          .replace(/([?&](?:api[-_]?key|key|token|secret)=)[^&\s]+/gi, "$1[REDACTED]")
          .replace(/\s+/g, " ")
          .slice(0, 240);
        if (attempt < 3 && /fetch failed|timeout|timed out|UND_ERR_CONNECT|ECONNRESET|EAI_AGAIN/i.test(safeReason)) {
          console.warn(`[tsn-cranker] RPC ${check} attempt ${attempt}/3 failed at ${displayRpcEndpoint(rpcUrl)}; retrying same gateway`);
          await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
          continue;
        }
        failures.push(`${displayRpcEndpoint(rpcUrl)} ${check}: ${safeReason}`);
        break;
      }
    }
  }
  throw new Error(`The configured TSN RPC gateway failed startup validation after same-endpoint retries; no alternate RPC was attempted. ${failures.join("; ")}`);
}
const operator = () => {
  const path = resolve(
    process.env.TSN_CRANKER_KEYPAIR_PATH ||
      process.env.KEYPAIR_PATH ||
      "./keys/cranker-keypair.json",
  );
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]),
  );
};
const hash = (value: string) =>
  createHash("sha256").update(value, "utf8").digest();
const hex32 = (value: unknown, field: string) => {
  const bytes = Buffer.from(String(value ?? ""), "hex");
  if (bytes.length !== 32) throw new Error(`${field} must be 32 bytes`);
  return Uint8Array.from(bytes);
};
const hex64 = (value: unknown, field: string) => {
  const bytes = Buffer.from(String(value ?? ""), "hex");
  if (bytes.length !== 64) throw new Error(`${field} must be 64 bytes`);
  return Uint8Array.from(bytes);
};

async function receiverRequest<T>(
  signer: Keypair,
  method: "POST" | "PATCH" | "PUT",
  body: Record<string, unknown>,
  path = "/api/cranker/work",
  signal?: AbortSignal,
  lane: "FUNDING" | "NATIVE" = "NATIVE",
): Promise<T> {
  const bodyText = JSON.stringify(body);
  const publicKey = signer.publicKey.toBase58();
  const receiverUrl = receiver();

  async function establishSession(): Promise<ReceiverSession> {
    let challenge: Response;
    try {
      challenge = await fetch(`${receiverUrl}/api/cranker/auth/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ publicKey }),
        signal,
      });
    } catch (error) {
      if (signal) throw error;
      throw new Error(`Receiver challenge request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (signal && confirmedReportAvailabilityError(challenge.status)) throw new RetryableConfirmedReportError("Receiver challenge temporarily unavailable");
    if (!challenge.ok) throw new Error(`Receiver challenge failed (${challenge.status}): ${(await challenge.text()).slice(0, 300)}`);
    const challengeData = await challenge.json() as { nonce?: string };
    if (!challengeData.nonce) throw new Error("Receiver challenge is malformed");

    const timestamp = String(Math.floor(Date.now() / 1000));
    const proofMessage = `TSN_RECEIVER_CRANKER_SESSION_V1|${publicKey}|${timestamp}|${challengeData.nonce}`;
    const proof = Buffer.from(nacl.sign.detached(Buffer.from(proofMessage), signer.secretKey)).toString("base64");
    const response = await fetch(`${receiverUrl}/api/cranker/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicKey, nonce: challengeData.nonce, timestamp, signature: proof }),
      signal,
    });
    if (signal && confirmedReportAvailabilityError(response.status)) throw new RetryableConfirmedReportError("Receiver session temporarily unavailable");
    if (!response.ok) throw new Error(`Receiver session request failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
    const data = await response.json() as { sessionId?: string; token?: string; expiresAt?: string };
    const expiresAtMs = Date.parse(String(data.expiresAt ?? ""));
    if (!data.sessionId || !data.token || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      throw new Error("Receiver session response is malformed");
    }
    return {
      receiverUrl,
      publicKey,
      sessionId: data.sessionId,
      token: data.token,
      expiresAtMs,
      lastUsedAtMs: Date.now(),
      nextCounter: 1,
    };
  }

  async function getSession() {
    const now = Date.now();
    const cached = receiverSessions[lane];
    if (cached && cached.receiverUrl === receiverUrl && cached.publicKey === publicKey
      && cached.expiresAtMs - now > 30_000 && now - cached.lastUsedAtMs < RECEIVER_SESSION_IDLE_REAUTH_MS) return cached;
    receiverSessions[lane] = await establishSession();
    return receiverSessions[lane];
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const session = await getSession();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const counter = String(session.nextCounter++);
    const digest = createHash("sha256").update(bodyText).digest("hex");
    const message = `TSN_RECEIVER_CRANKER_SESSION_REQUEST_V1|${method}|${path}|${timestamp}|${session.sessionId}|${counter}|${digest}`;
    const signature = Buffer.from(nacl.sign.detached(Buffer.from(message), signer.secretKey)).toString("base64");
    const response = await fetch(`${receiverUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-cranker-public-key": publicKey,
        "x-cranker-session-id": session.sessionId,
        "x-cranker-session-token": session.token,
        "x-cranker-counter": counter,
        "x-cranker-timestamp": timestamp,
        "x-cranker-signature": signature,
      },
      body: bodyText,
      signal,
    });
    const responseText = await response.text();
    if (response.status === 401 && /CRANKER_SESSION_(?:INVALID|EXPIRED)/.test(responseText) && attempt === 0) {
      if (receiverSessions[lane] === session) receiverSessions[lane] = null;
      continue;
    }
    session.lastUsedAtMs = Date.now();
    if (!response.ok) {
      let rejection: { detail?: unknown; error?: unknown } = {};
      try { rejection = JSON.parse(responseText) as { detail?: unknown; error?: unknown }; } catch { /* Keep unstructured failures descriptive. */ }
      const nativeReason = nativeConflictReason(response.status, rejection)
        ?? nativeSigningAvailabilityReason(path, response.status, rejection);
      if (nativeReason) throw new Error(nativeReason);
      if (signal && confirmedReportAvailabilityError(response.status, rejection.error)) throw new RetryableConfirmedReportError("Receiver receipt verification temporarily unavailable");
      throw new Error(`Receiver request failed (${response.status}): ${responseText.slice(0, 300)}`);
    }
    return JSON.parse(responseText) as T;
  }
  throw new Error("Receiver session could not be renewed");
}

async function lease(signer: Keypair, supportedKinds: readonly Work["kind"][]): Promise<Work | null> {
  const response = await receiverRequest<{ work: Work | null }>(
    signer,
    "POST",
    { supportedKinds }, "/api/cranker/work", undefined,
    supportedKinds.includes("AUTHORIZED_FUNDING") ? "FUNDING" : "NATIVE",
  );
  return response.work;
}

async function report(
  signer: Keypair,
  work: Work,
  status: "CONFIRMED" | "FAILED",
  evidence: Record<string, unknown>,
) {
  const signature = typeof evidence.signature === "string" ? ` signature=${evidence.signature}` : "";
  crankerLog(`work report start id=${work.id} kind=${work.kind} status=${status}${signature}`);
  const send = (signal?: AbortSignal) => receiverRequest(signer, "PATCH", {
    id: work.id,
    owner: signer.publicKey.toBase58(),
    expectedVersion: work.stateVersion,
    status,
    evidence,
  }, "/api/cranker/work", signal, work.kind === "AUTHORIZED_FUNDING" ? "FUNDING" : "NATIVE");
  if (status === "CONFIRMED" && typeof evidence.signature === "string") {
    await sendConfirmedWorkReport(send, work.id, evidence.signature);
  } else {
    await send();
  }
  crankerLog(`work report accepted id=${work.id} status=${status}`);
}

async function processAuthorizedFunding(
  signer: Keypair,
  work: Work,
  rpcUrl: string,
) {
  const payload = work.verification?.verifiedPayload;
  if (payload?.senderFundingMode !== "tcap_funded_note_v1" || work.verification?.verificationType !== "TSN_TCAP_GPRU_HIDDEN_HEAD_V1") {
    throw new Error("Node-verified atomic TCAP funding is required");
  }
  const auth = work.authorization;
  const transition = auth?.transition as Record<string, any> | undefined;
  const verifiedTransition = payload.tcapCreditTransition as Record<string, any> | undefined;
  if (auth?.kind !== "TSN_TCAP_GPRU_CREDIT_AUTHORIZATION_V1" || !transition || !verifiedTransition
      || !sameTcapCreditTransition(transition, verifiedTransition) || transition.atomicDeposit !== true
      || String(auth.leaseId) !== (work.crankerLease?.leaseId ?? work.id)
      || Number(auth.leaseVersion) !== Number(work.crankerLease?.version ?? work.stateVersion)
      || String(auth.leaseExpiresAt) !== work.crankerLease?.expiresAt
      || Number(auth.expiresAtTs) <= Math.floor(Date.now() / 1000)) {
    throw new Error("Atomic TCAP authorization does not match the Node attestation and active lease");
  }
  const { terms, ownerSignature, permit } = readSignedTcapDepositPermit(payload.senderFundingDepositPermit, TCAP_PROGRAM_ID);
  if (terms.route !== "native") throw new Error("Native TCAP funding requires a native deposit permit");
  const permitDigest = permit.digest.toString("hex");
  if (work.fundingPermit?.digest && work.fundingPermit.digest !== permitDigest) throw new Error("TCAP permit digest differs from Receiver ingress");
  if (String(terms.config) !== String(transition.tcapConfig) || String(terms.assetEntry) !== String(transition.assetEntry)
      || String(terms.target) !== String(transition.reserveState) || String(terms.fundingRoot) !== String(transition.fundingRootAccount)) {
    throw new Error("Signed deposit permit accounts differ from the Node-attested credit transition");
  }
  const mother = await tsnFetchMotherEscrowOnChain(rpcUrl);
  if (!mother?.valid || !mother.authority) throw new Error("On-chain Mother Escrow authority is unavailable");
  const authority = new PublicKey(mother.authority);
  const connection = createSolanaConnection(rpcUrl);
  const commitmentRoot = new PublicKey(String(transition.commitmentRoot));
  const fundingRootAccount = new PublicKey(String(transition.fundingRootAccount));
  const tipProgramId = new PublicKey("TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT");
  const [tipRouteRoot] = PublicKey.findProgramAddressSync([Buffer.from("tip:route-merkle-root:v1")], tipProgramId);
  const [gpruVerifier] = PublicKey.findProgramAddressSync([Buffer.from("gpru:hidden-head-verifier:v1")], GPRU_PROGRAM_ID);
  const proof = transition.proof as Record<string, any>;
  if (!proof || !Array.isArray(proof.publicInputs) || proof.publicInputs.length !== 13) throw new Error("Atomic TCAP transition is missing its GPRU proof");
  const publicInputs = proof.publicInputs.map((value: unknown) => String(value));
  const previousTcapRoot = Buffer.from(hex32(transition.previousTcapRoot, "previousTcapRoot"));
  const rootBefore = await connection.getAccountInfo(commitmentRoot, "confirmed");
  const rootDisc = hash("account:TcapCommitmentRootStateV1").subarray(0, 8);
  if (!rootBefore || !rootBefore.owner.equals(TCAP_PROGRAM_ID) || rootBefore.data.length !== 124
      || !rootBefore.data.subarray(0, 8).equals(rootDisc)
      || !rootBefore.data.subarray(12, 44).equals(previousTcapRoot)
      || rootBefore.data.readBigUInt64LE(80) + 1n !== BigInt(String(transition.tcapRootSequence))) {
    throw new Error("TCAP_SHARED_REPLAY_ROOT_CHANGED_BEFORE_SETTLEMENT");
  }
  const baseCount = String(transition.fundingBaseCount ?? "");
  const fundingRootBefore = await connection.getAccountInfo(fundingRootAccount, "confirmed");
  assertFundingRoot(fundingRootBefore, fundingRootAccount, String(transition.fundingBaseRoot), baseCount, true);
  const creditInstruction = buildTsnTinCreditV1Instruction({
    authority, motherEscrow: new PublicKey(mother.address), config: new PublicKey(String(transition.tcapConfig)),
    commitmentRoot, assetEntry: new PublicKey(String(transition.assetEntry)), authorizationDigest: String(transition.authorizationDigest),
    validAfterSlot: String(transition.validAfterSlot), expiresAtSlot: String(transition.expiresAtSlot),
    previousTcapRoot: String(transition.previousTcapRoot), tcapRootSequence: String(transition.tcapRootSequence),
    tokenId: Number(transition.tokenId), nullifier: String(transition.nullifier), reserveState: new PublicKey(String(transition.reserveState)),
    fundingRootAccount, accountingEpoch: new PublicKey(String(transition.accountingEpoch)), tipRouteRoot, gpruVerifier,
    proof: { publicInputs, proofA: String(proof.proofA), proofB: String(proof.proofB), proofC: String(proof.proofC),
      actionKind: Number(proof.actionKind), tokenId: Number(proof.tokenId), amountCommitment: String(proof.amountCommitment),
      authorizationCommitment: String(proof.authorizationCommitment) }, amountCommitment: String(transition.amountCommitment),
  });
  const memoDocument = transition.memoDocument;
  if (!memoDocument || typeof memoDocument !== "object" || Array.isArray(memoDocument)) throw new Error("Atomic transition is missing its encrypted DBrix transaction record");
  const memoInstruction = createDbrixSettlementMemoInstruction({
    payer: signer.publicKey, document: memoDocument as Record<string, unknown>, expectedSlots: transition.memoLedgerSlots,
    expectedPayload: transition.memoBodyPayload, expectedMemoPayload: transition.memoPayload, expectedCommitment: transition.memoCommitment,
    successorPortfolioRoot: publicInputs[6]!, successorBalancePoint: { x: publicInputs[7]!, y: publicInputs[8]! },
    actionCommitment: publicInputs[3]!, encryptedBlindingDelta: publicInputs[9]!,
    deltaEphemeralPublicX: publicInputs[10]!, deltaEphemeralPublicY: publicInputs[11]!,
  });
  const permitInstructions = buildTcapDepositPermitInstructions(terms, ownerSignature, signer.publicKey);
  const signature = await sendMotherNodeCoSignedInstruction(rpcUrl, signer, authority, work,
    [...permitInstructions, creditInstruction, memoInstruction], "TCAP_FUND_AND_TIN_CREDIT_V1", "FUNDING", { permitDigest });
  const expectedNextRoot = Buffer.from(hex32(publicInputs[1]!, "proof.publicInputs[1]"));
  const rootAfter = await connection.getAccountInfo(commitmentRoot, "confirmed");
  if (!rootAfter || !rootAfter.owner.equals(TCAP_PROGRAM_ID) || rootAfter.data.length !== 124
      || !rootAfter.data.subarray(0, 8).equals(rootDisc)
      || !rootAfter.data.subarray(44, 76).equals(previousTcapRoot)
      || !rootAfter.data.subarray(12, 44).equals(expectedNextRoot)
      || rootAfter.data.readBigUInt64LE(80) !== BigInt(String(transition.tcapRootSequence))) {
    throw new Error("Atomic TIN credit did not advance TCAP's shared replay root");
  }
  assertFundingRoot(await connection.getAccountInfo(fundingRootAccount, "confirmed"), fundingRootAccount,
    publicInputs[12]!, (BigInt(baseCount) + 1n).toString());
  const redeemed = await findTcapDepositPermitRedemption(connection, terms, ownerSignature);
  if (!redeemed || redeemed.signature !== signature) throw new Error("Atomic transaction did not redeem the exact deposit permit");
  await report(signer, work, "CONFIRMED", { signature, stage: "TCAP_FUND_AND_TIN_CREDIT_V1_CONFIRMED",
    permitDigest, sequence: String(transition.tcapRootSequence), authorizationDigest: String(transition.authorizationDigest) });
}

async function processPrivateCoordination(signer: Keypair, work: Work, rpcUrl: string) {
  if (work.kind !== "TCAP_EPOCH_ACCOUNTING") throw new Error("WORK_KIND_UNSUPPORTED");
  const auth = work.authorization;
  const value = auth?.transition as Record<string, any> | undefined;
  if (auth?.kind !== "TSN_TCAP_COORDINATION_AUTHORIZATION_V1" || !value
      || String(auth.leaseId) !== (work.crankerLease?.leaseId ?? work.id)
      || Number(auth.leaseVersion) !== Number(work.crankerLease?.version ?? work.stateVersion)
      || String(auth.leaseExpiresAt) !== work.crankerLease?.expiresAt
      || Number(auth.expiresAtTs) <= Math.floor(Date.now()/1000)) throw new Error("PRIVATE_COORDINATION_AUTHORIZATION_INVALID");
  const field = "tcapEpochAccounting";
  if (stableJson(value) !== stableJson(work.verification?.verifiedPayload?.[field])) throw new Error("PRIVATE_COORDINATION_ATTESTATION_MISMATCH");
  const mother = await tsnFetchMotherEscrowOnChain(rpcUrl);
  if (!mother?.valid || !mother.authority) throw new Error("Mother authority unavailable");
  const authority = new PublicKey(mother.authority);
  const common = { authority, mother:new PublicKey(mother.address), config:new PublicKey(String(value.tcapConfig)), assetEntry:new PublicKey(String(value.assetEntry)) };
  const instruction = buildTcapAccountCreditEpochV1Instruction({ ...common, reserveState:new PublicKey(String(value.reserveState)), epoch:new PublicKey(String(value.accountingEpoch)), total:BigInt(value.total), proof:value.proof });
  const label = "TCAP_EPOCH_ACCOUNTING_V1";
  const signature = await sendMotherNodeCoSignedInstruction(rpcUrl,signer,authority,work,instruction,label);
  await report(signer,work,"CONFIRMED",{signature,stage:label+"_CONFIRMED"});
}

async function processTinDebit(signer: Keypair, work: Work, rpcUrl: string) {
  const auth = work.authorization;
  if (work.verification?.verificationType !== "TSN_TIN_DEBIT_V1" || auth?.kind !== "TSN_TCAP_GPRU_TIN_DEBIT_AUTHORIZATION_V1"
      || String(auth.leaseId) !== (work.crankerLease?.leaseId ?? work.id)
      || Number(auth.leaseVersion) !== Number(work.crankerLease?.version ?? work.stateVersion)
      || String(auth.leaseExpiresAt) !== work.crankerLease?.expiresAt) throw new Error("TIN_DEBIT_AUTHORIZATION_LEASE_INVALID");
  if (Number(auth.expiresAtTs) <= Math.floor(Date.now() / 1000)) throw new Error("TCAP transfer authorization expired");
  if (stableJson(auth.transition) !== stableJson(work.verification?.verifiedPayload?.tcapTinDebitTransition)) throw new Error("TIN_DEBIT_ATTESTATION_MISMATCH");
  const mother = await tsnFetchMotherEscrowOnChain(rpcUrl);
  if (!mother?.valid || !mother.authority) throw new Error("On-chain Mother Escrow authority is unavailable");
  const authority = new PublicKey(mother.authority);
  const { accounts, proof, transition, instructions } = buildPublicTinDebitInstructionsV1(auth.transition, authority, new PublicKey(mother.address));
  const connection = createSolanaConnection(rpcUrl);
  const rootDisc = hash("account:TcapCommitmentRootStateV1").subarray(0, 8);
  const rootBefore = await connection.getAccountInfo(accounts.commitmentRoot, "confirmed");
  if (!rootBefore || !rootBefore.owner.equals(accounts.tcapProgram) || rootBefore.data.length !== 124
      || !rootBefore.data.subarray(0, 8).equals(rootDisc)
      || !rootBefore.data.subarray(12, 44).equals(Buffer.from(proof.publicInputs[0], "hex"))
      || rootBefore.data.readBigUInt64LE(80) !== BigInt(`0x${proof.publicInputs[3]}`)) throw new Error("TCAP_SHARED_REPLAY_ROOT_CHANGED_BEFORE_SETTLEMENT");
  const signature = await sendMotherNodeCoSignedInstruction(rpcUrl, signer, authority, work, instructions, "TCAP_GPRU_TIN_DEBIT_V1");
  const rootAfter = await connection.getAccountInfo(accounts.commitmentRoot, "confirmed");
  if (!rootAfter || !rootAfter.owner.equals(accounts.tcapProgram) || rootAfter.data.length !== 124
      || !rootAfter.data.subarray(0, 8).equals(rootDisc)
      || !rootAfter.data.subarray(44, 76).equals(Buffer.from(proof.publicInputs[0], "hex"))
      || !rootAfter.data.subarray(12, 44).equals(Buffer.from(proof.publicInputs[1], "hex"))
      || rootAfter.data.readBigUInt64LE(80).toString() !== transition.tcapRootSequence) throw new Error("Confirmed transfer did not advance TCAP's shared replay root atomically");
  await report(signer, work, "CONFIRMED", { signature, stage: "TCAP_GPRU_TIN_DEBIT_V1_CONFIRMED",
    sequence: transition.tcapRootSequence, authorizationDigest: transition.authorizationDigest });
}

function base64Bytes(value: unknown, field: string, allowEmpty = false) {
  if (typeof value !== "string" || (!allowEmpty && !value))
    throw new Error(`TIN operation is missing ${field}`);
  return Buffer.from(value, "base64");
}

function legacyTransactionWireSize(tx: Transaction, feePayer: PublicKey) {
  const shortVecLength = (length: number) => {
    let bytes = 1;
    for (let value = length; value >= 0x80; value >>= 7) bytes += 1;
    return bytes;
  };
  const originalFeePayer = tx.feePayer;
  const originalBlockhash = tx.recentBlockhash;
  try {
    tx.feePayer = feePayer;
    // A blockhash is always 32 bytes, so a fixed valid public key is enough
    // to measure the message without making an RPC call or signing it.
    tx.recentBlockhash = SystemProgram.programId.toBase58();
    const message = tx.compileMessage();
    const messageBytes =
      3 +
      shortVecLength(message.accountKeys.length) +
      message.accountKeys.length * 32 +
      32 +
      shortVecLength(tx.instructions.length) +
      tx.instructions.reduce(
        (total, instruction) =>
          total +
          1 +
          shortVecLength(instruction.keys.length) +
          instruction.keys.length +
          shortVecLength(instruction.data.length) +
          instruction.data.length,
        0,
      );
    return (
      shortVecLength(message.header.numRequiredSignatures) +
      message.header.numRequiredSignatures * 64 +
      messageBytes
    );
  } finally {
    tx.feePayer = originalFeePayer;
    tx.recentBlockhash = originalBlockhash;
  }
}

async function sendCrankerInstruction(
  connection: Connection,
  signer: Keypair,
  instructions: TransactionInstruction | TransactionInstruction[],
  label: string,
  additionalSigners: Keypair[] = [],
) {
  const tx = new Transaction().add(...(Array.isArray(instructions) ? instructions : [instructions]));
  tx.feePayer = signer.publicKey;
  const size = legacyTransactionWireSize(tx, signer.publicKey);
  if (size > 1232) {
    throw new Error(`TSN staging instruction is ${size} bytes, over Solana's 1232-byte packet limit`);
  }
  crankerLog(`tx submit step=${label} bytes=${size}/1232`);
  const signature = await connection.sendTransaction(tx, [signer, ...additionalSigners], {
    skipPreflight: false,
  });
  crankerLog(`tx sent step=${label} signature=${signature}`);
  try { await confirmSignatureViaRpc(connection, signature, label); }
  catch (error) { crankerLog(`tx confirmation failed step=${label} signature=${signature} error=${error instanceof Error ? error.message : String(error)}`); throw error; }
  crankerLog(`tx confirmed step=${label} signature=${signature}`);
  return signature;
}

async function sendMotherNodeCoSignedInstruction(
  rpcUrl: string,
  signer: Keypair,
  motherAuthority: PublicKey,
  work: Work,
  instructions: TransactionInstruction | TransactionInstruction[],
  label: string,
  lane: "FUNDING" | "NATIVE" = "NATIVE",
  checkpointExtras: Record<string, unknown> = {},
) {
  const payerSigner = await createKeyPairTransactionSigner(signer.secretKey);
  if (work.result && Object.keys(work.result).length) throw new Error("TCAP_SETTLEMENT_EXECUTION_CHECKPOINT_PRESENT");
  const mother = createMotherNodeTransactionSigner(motherAuthority, async (messageBase64) => {
    return receiverRequest<unknown>(
      signer,
      "POST",
      { workId: work.id, messageBase64 },
      "/api/cranker/settlement-signature",
    );
  });
  crankerLog(`tx submit step=${label} format=v1 signer=Mother-Node`);
  const signature = await sendSettlementV1(
    Array.isArray(instructions) ? instructions : [instructions],
    { payerSigner, additionalSigners: [mother.signer], rpcUrl, signedBlockhashContextSlot: mother.getBlockhashContextSlot,
      onSigned: async submission => {
        // Retain identity in memory even if Receiver's acknowledgement is lost.
        work.result = { ...submission, ...checkpointExtras, stage: `${label}_SIGNED` };
        await receiverRequest(signer, "PUT", {
          id: work.id, expectedVersion: work.stateVersion, evidence: work.result,
        }, "/api/cranker/work", undefined, lane);
        crankerLog(`tx signed and recorded step=${label} signature=${submission.signature} bytes=${submission.wireBytes}/4096 transport=HTTP`);
      } },
  );
  crankerLog(`tx sent and confirmed step=${label} signature=${signature}`);
  return signature;
}

async function submitStagedTinV1Creation(params: {
  connection: Connection;
  signer: Keypair;
  programId: PublicKey;
  owner: PublicKey;
  registry: PublicKey;
  payload: Record<string, unknown>;
  intentHash: Buffer | Uint8Array;
  identityEnvelope: Buffer;
  recoveryEnvelope: Buffer;
  masterSeed: Buffer;
  ownerProof: TransactionInstruction;
}) {
  const {
    connection,
    signer,
    programId,
    owner,
    registry,
    payload,
    intentHash,
    identityEnvelope,
    recoveryEnvelope,
    masterSeed,
    ownerProof,
  } = params;
  const stage = getTinV1CreationStagingPda(owner, intentHash, programId);
  const stageParams = serializeTinV1CreationStageParams({
    ownerPubkey: owner,
    lookupCommitment: hex32(payload.lookupCommitment, "lookupCommitment"),
    intentHash,
    encryptedIdentityEnvelopeLength: identityEnvelope.length,
    encryptedTinRecoveryLength: recoveryEnvelope.length,
    encryptedMasterSeedLength: masterSeed.length,
    encryptedMetadataHash: hex32(payload.encryptedMetadataHash, "encryptedMetadataHash"),
    routeVersion: BigInt(String(payload.routeVersion)),
    routeNonce: hex32(payload.routeNonce, "routeNonce"),
    tipRouteVersion: 1,
    gpruElgamalKeyVersion: Number(payload.gpruElgamalKeyVersion) as 1,
    gpruElgamalPublicKey: hex32(payload.gpruElgamalPublicKey, "gpruElgamalPublicKey"),
    gpruElgamalKeyCommitment: hex32(payload.gpruElgamalKeyCommitment, "gpruElgamalKeyCommitment"),
    gpruBalanceScanKeyVersion: Number(payload.gpruBalanceScanKeyVersion) as 1,
    gpruBalanceScanPublicKeyX: hex32(payload.gpruBalanceScanPublicKeyX, "gpruBalanceScanPublicKeyX"),
    gpruBalanceScanPublicKeyY: hex32(payload.gpruBalanceScanPublicKeyY, "gpruBalanceScanPublicKeyY"),
    policyCommitment: hex32(payload.policyCommitment, "policyCommitment"),
    expiryTs: BigInt(String(payload.expiry)),
  });
  const stageSig = await sendCrankerInstruction(
    connection,
    signer,
    new TransactionInstruction({
      programId,
      keys: [
        { pubkey: signer.publicKey, isSigner: true, isWritable: true },
        { pubkey: stage, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: stageParams,
    }),
    "tin-v1.stage.initialize",
  );
  crankerLog(`TIN stage initialized workId=${String(payload.intentId ?? "unknown")} address=${stage.toBase58()}`);
  const chunkSigs = [stageSig];
  const blobs = [
    ["identity", identityEnvelope] as const,
    ["owner_recovery", recoveryEnvelope] as const,
    ["master_seed", masterSeed] as const,
  ];
  for (const [kind, blob] of blobs) {
    for (let offset = 0; offset < blob.length; offset += 700) {
      const data = serializeTinV1CreationChunkParams({
        kind,
        offset,
        bytes: blob.subarray(offset, offset + 700),
      });
      const signature = await sendCrankerInstruction(
        connection,
        signer,
        new TransactionInstruction({
          programId,
          keys: [
            { pubkey: signer.publicKey, isSigner: true, isWritable: true },
            { pubkey: stage, isSigner: false, isWritable: true },
          ],
          data,
        }),
        `tin-v1.stage.chunk.${kind}.offset-${offset}.length-${Math.min(700, blob.length - offset)}`,
      );
      chunkSigs.push(signature);
    }
    crankerLog(`TIN stage blob complete kind=${kind} bytes=${blob.length}`);
  }

  const finalData = serializeTinV1CreationFinalizeParams({ intentHash });
  const finalizeInstruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: signer.publicKey, isSigner: true, isWritable: true },
      { pubkey: getTinsGlobalStatePda(programId), isSigner: false, isWritable: true },
      { pubkey: getTipRouteMerkleRootV1Pda(programId), isSigner: false, isWritable: true },
      { pubkey: registry, isSigner: false, isWritable: true },
      { pubkey: getTinV1OwnerRecoveryPda(owner, programId), isSigner: false, isWritable: true },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: stage, isSigner: false, isWritable: true },
    ],
    data: finalData,
  });
  const signature = await sendCrankerInstruction(
    connection,
    signer,
    [
      // Route-root initialization and append hashing can exceed the default
      // transaction compute budget. Request Solana's per-transaction maximum
      // for this finalization only; the owner proof remains immediately before
      // the TIP instruction that verifies it.
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ownerProof,
      finalizeInstruction,
    ],
    "tin-v1.stage.finalize",
  );
  return { signature, stage: stage.toBase58(), stagingSignatures: chunkSigs };
}

async function processTinOperation(
  signer: Keypair,
  work: Work,
  rpcUrl: string,
) {
  const payload = work.verification?.verifiedPayload;
  if (!payload || payload.intentType !== "tin_creation") {
    throw new Error(
      "Only verified tin_creation operations are executable by the Cranker",
    );
  }
  if (Number(payload.tipRouteVersion) !== 1) {
    throw new Error("Cranker accepts only the current TIN GPRU route version");
  }
  if (Number(payload.gpruElgamalKeyVersion) !== 1) {
    throw new Error("Cranker accepts only GPRU ElGamal key version 1");
  }
  const gpruElgamalPublicKey = hex32(payload.gpruElgamalPublicKey, "gpruElgamalPublicKey");
  const gpruElgamalKeyCommitment = hex32(payload.gpruElgamalKeyCommitment, "gpruElgamalKeyCommitment");
  const expectedGpruElgamalKeyCommitment = createHash("sha256").update(Buffer.concat([
    Buffer.from("TSN_GPRU_ELGAMAL_KEY_COMMITMENT_V1\0", "utf8"),
    Buffer.from([1]),
    Buffer.from(gpruElgamalPublicKey),
  ])).digest();
  if (!expectedGpruElgamalKeyCommitment.equals(Buffer.from(gpruElgamalKeyCommitment))) {
    throw new Error("GPRU ElGamal public key does not match its commitment");
  }
  const programId = new PublicKey(
    process.env.TINS_PROGRAM_ID ||
      "TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT",
  );
  const owner = new PublicKey(String(payload.ownerPubkey));
  // TIN V1 keeps the human TIN inside the encrypted identity envelope.
  if (
    typeof payload.lookupCommitment !== "string" ||
    !payload.lookupCommitment ||
    typeof payload.encryptedIdentityEnvelope !== "string" ||
    !payload.encryptedIdentityEnvelope ||
    typeof payload.encryptedTinRecovery !== "string" ||
    !payload.encryptedTinRecovery ||
    payload.tin
  ) {
    throw new Error("Cranker accepts only verified private TIN V1 creation work with encrypted identity data");
  }
  const lookupCommitment = hex32(payload.lookupCommitment, "lookupCommitment");
  const intentHash = hex32(payload.ownerIntentHash, "ownerIntentHash");
  const identityEnvelope = base64Bytes(payload.encryptedIdentityEnvelope, "encryptedIdentityEnvelope");
  const recoveryEnvelope = base64Bytes(payload.encryptedTinRecovery, "encryptedTinRecovery");
  const masterSeed = base64Bytes(payload.encryptedMasterSeed, "encryptedMasterSeed");
  const registry = PublicKey.findProgramAddressSync(
    [Buffer.from("tin-v1"), lookupCommitment],
    programId,
  )[0];
  const instructionData = serializeTinV1CreationParams({
    ownerPubkey: owner,
    lookupCommitment,
    encryptedTinRecovery: recoveryEnvelope,
    encryptedIdentityEnvelope: identityEnvelope,
    encryptedMasterSeed: masterSeed,
    encryptedMetadataHash: hex32(payload.encryptedMetadataHash, "encryptedMetadataHash"),
    routeVersion: BigInt(String(payload.routeVersion)),
    routeNonce: hex32(payload.routeNonce, "routeNonce"),
    tipRouteVersion: 1,
    gpruElgamalKeyVersion: 1,
    gpruElgamalPublicKey,
    gpruElgamalKeyCommitment,
    gpruBalanceScanKeyVersion: 1,
    gpruBalanceScanPublicKeyX: hex32(payload.gpruBalanceScanPublicKeyX, "gpruBalanceScanPublicKeyX"),
    gpruBalanceScanPublicKeyY: hex32(payload.gpruBalanceScanPublicKeyY, "gpruBalanceScanPublicKeyY"),
    policyCommitment: hex32(payload.policyCommitment, "policyCommitment"),
    intentHash,
    expiryTs: BigInt(String(payload.expiry)),
  });
  const connection = createSolanaConnection(rpcUrl);
  const ownerSignature = base64Bytes(payload.ownerSignature, "ownerSignature");
  if (typeof payload.ownerIntentMessage !== "string" || payload.ownerIntentMessage.length === 0) {
    throw new Error("Verified TIN owner approval message is missing");
  }
  const signatureMessage = Buffer.from(payload.ownerIntentMessage, "utf8");
  const ownerProof = Ed25519Program.createInstructionWithPublicKey({
    publicKey: owner.toBytes(),
    message: signatureMessage,
    signature: ownerSignature,
  });
  const tinInstruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: signer.publicKey, isSigner: true, isWritable: true },
      {
        pubkey: getTinsGlobalStatePda(programId),
        isSigner: false,
        isWritable: true,
      },
      {
        pubkey: getTipRouteMerkleRootV1Pda(programId),
        isSigner: false,
        isWritable: true,
      },
      { pubkey: registry, isSigner: false, isWritable: true },
      { pubkey: getTinV1OwnerRecoveryPda(owner, programId), isSigner: false, isWritable: true },
      {
        pubkey: SYSVAR_INSTRUCTIONS_PUBKEY,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(instructionData),
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ownerProof,
    tinInstruction,
  );
  const transactionBytes = legacyTransactionWireSize(tx, signer.publicKey);
  crankerLog(
    `TIN creation start workId=${work.id} registry=${registry.toBase58()} recovery=${getTinV1OwnerRecoveryPda(owner, programId).toBase58()} txBytes=${transactionBytes} path=${transactionBytes > 1232 ? "staged" : "direct"} identityBytes=${identityEnvelope.length} recoveryBytes=${recoveryEnvelope.length} seedBytes=${masterSeed.length}`,
  );
  let signature: string;
  let staging: { stage: string; stagingSignatures: string[] } | null = null;
  if (transactionBytes > 1232) {
    const result = await submitStagedTinV1Creation({
      connection,
      signer,
      programId,
      owner,
      registry,
      payload,
      intentHash,
      identityEnvelope,
      recoveryEnvelope,
      masterSeed,
      ownerProof,
    });
    signature = result.signature;
    staging = { stage: result.stage, stagingSignatures: result.stagingSignatures };
  } else {
    crankerLog(`tx submit step=tin-v1.create-direct bytes=${transactionBytes}/1232`);
    signature = await connection.sendTransaction(tx, [signer], {
      skipPreflight: false,
    });
    crankerLog(`tx sent step=tin-v1.create-direct signature=${signature}`);
    try {
      await connection.confirmTransaction(signature, "confirmed");
    } catch (error) {
      crankerLog(`tx confirmation failed step=tin-v1.create-direct signature=${signature} error=${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    crankerLog(`tx confirmed step=tin-v1.create-direct signature=${signature}`);
  }
  crankerLog(`TIN create transaction confirmed workId=${work.id} signature=${signature}`);
  const createdAccount = await connection.getAccountInfo(registry, "confirmed");
  if (!createdAccount || !createdAccount.owner.equals(programId))
    throw new Error("CreateTinV1 confirmed but the registry account was not found under the TIN program");
  if (createdAccount.data.length < 40 || createdAccount.data[0] !== TIN_V1_REGISTRY_SCHEMA_VERSION || createdAccount.data[2] !== 1
      || !createdAccount.data.subarray(8, 40).equals(lookupCommitment))
    throw new Error("CreateTinV1 registry account failed the schema version, status, or lookup commitment check");
  crankerLog(`TIN registry verified workId=${work.id} registry=${registry.toBase58()} schemaVersion=${TIN_V1_REGISTRY_SCHEMA_VERSION} status=active accountBytes=${createdAccount.data.length}`);
  await report(signer, work, "CONFIRMED", {
    stage: "TIN_V1_REGISTRY_CREATED",
    signature,
    registry: registry.toBase58(),
    ...(staging ? { stagedCreation: staging } : {}),
  });
}

async function main() {
  const signer = operator();
  await selectReceiver();
  const { rpcUrl, mother } = await resolveWorkingSolanaRpcUrl();
  const cranker = getTsnCrankerPda({
    motherEscrow: new PublicKey(mother.address),
    operator: signer.publicKey,
  });
  console.log(
    `[tsn-cranker] operator=${signer.publicKey.toBase58()} cranker=${cranker.toBase58()} receiver=${receiver()}`,
  );
  const sleep = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));
  const acquireLeaseTurn = createCrankerLeaseGate({ clock: () => performance.now(), sleep });
  const lanes: readonly (readonly Work["kind"][])[] = [FUNDING_WORK_KINDS, NATIVE_WORK_KINDS];
  const pollMs = Number(process.env.TSN_CRANKER_POLL_MS ?? 2000);
  const wakeGate = createCrankerWakeGate({
    clock: Date.now,
    pollMs,
    recoveryMs: lane => lane === "FUNDING" ? 10_000 : 60_000,
    readCursor: async () => {
      const response = await fetch(`${receiver()}/api/cranker/wake`, {
        cache: "no-store", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("CRANKER_WAKE_UNAVAILABLE");
      const body = await response.json() as { cursor?: unknown };
      if (typeof body.cursor !== "string" || !/^(?:empty|[0-9a-f-]{36})$/i.test(body.cursor)) {
        throw new Error("CRANKER_WAKE_CURSOR_INVALID");
      }
      return body.cursor;
    },
  });
  await Promise.all(lanes.map(supportedKinds => runCrankerWorkLoop<Work>({
    supportedKinds,
    lease: async kinds => {
      const lane = kinds.includes("AUTHORIZED_FUNDING") ? "FUNDING" : "NATIVE";
      if (!await wakeGate.shouldClaim(lane)) return null;
      try {
        await acquireLeaseTurn();
        const work = await lease(signer, kinds);
        wakeGate.receivedWork(lane, work !== null);
        return work;
      } catch (error) {
        wakeGate.receivedWork(lane, true);
        throw error;
      }
    },
    process: (work, claimMs) => processLeasedWork(signer, work, rpcUrl, claimMs),
    sleep, pollMs,
    pollFailed: error => console.error(`[tsn-cranker] poll failed lane=${supportedKinds.includes("AUTHORIZED_FUNDING") ? "FUNDING" : "NATIVE"}: ${error instanceof Error ? error.message : String(error)}`),
  })));
}

async function processLeasedWork(signer: Keypair, work: Work, rpcUrl: string, claimMs: number) {
  crankerLog(`work leased id=${work.id} kind=${work.kind} stateVersion=${work.stateVersion} claimMs=${claimMs} verifiedAgeMs=${Date.now() - Date.parse(String(work.verification?.nodeAttestation?.signedAt ?? ""))}`);
  try {
    verifyNodeAttestation(work);
    if (work.kind === "AUTHORIZED_FUNDING")
      await processAuthorizedFunding(signer, work, rpcUrl);
    else if (work.kind === "TIN_OPERATION")
      await processTinOperation(signer, work, rpcUrl);
    else if (work.kind === "TCAP_EPOCH_ACCOUNTING") await processPrivateCoordination(signer, work, rpcUrl);
    else if (work.kind === "TIN_DEBIT") await processTinDebit(signer, work, rpcUrl);
    else throw new Error("WORK_KIND_UNSUPPORTED");
  } catch (error) {
    if (error instanceof ConfirmedReceiptReportPending) {
      crankerLog(error.message);
      return;
    }
    crankerLog(`work processing failed id=${work.id} kind=${work.kind} error=${error instanceof Error ? error.message : String(error)}`);
    const retryReason = nativeWorkRetryReason(work, error);
    if (retryReason) {
      try {
        await receiverRequest(signer, "POST", {
          id: work.id, expectedVersion: work.stateVersion, reason: retryReason,
        }, "/api/cranker/work/retry");
        crankerLog(`unsigned native work requeued id=${work.id}`);
      } catch (retryError) {
        // A concurrent receipt/version change must be reconciled; do not
        // overwrite it with FAILED or attempt a replacement transaction.
        console.error(retryError);
      }
      return;
    }
    await report(signer, work, "FAILED", {
      ...(work.result ?? {}),
      reason: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
    console.error(error);
  }
}


void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
