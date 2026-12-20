import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { createApproveCheckedInstruction, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import {
  type Connection, Ed25519Program, PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram,
  Transaction, TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { assertSenderFundingBlockhashContext, type SenderFundingBlockhashContext } from "./contracts.js";
import { canonicalFundingFieldHex } from "./gpru/funding-note.js";
import { GPRU_TCAP_PROGRAM_ID } from "./tcap-gpru-credit.js";
import { walletComputeBudgetError } from "./lib/wallet-compute-budget.js";

const PERMIT_DOMAIN = Buffer.from("trustlink:devnet:tcap-deposit-permit:v1\0");
const MESSAGE_PREFIX = "TrustLink Devnet TCAP deposit permit v1\n";
const DELEGATE_SEED = Buffer.from("tcap:deposit-delegate:v1");
const MAX_U64 = (1n << 64n) - 1n;

export type TcapDepositPermitTerms = {
  route: "native" | "channel";
  owner: PublicKey;
  source: PublicKey;
  config: PublicKey;
  assetEntry: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  /** Native reserve state or the Private Channel account. */
  target: PublicKey;
  vault: PublicKey;
  fundingRoot: PublicKey;
  /** Exact token amount, in base units. */
  amountBaseUnits: bigint;
  fundingNoteCommitment: string;
  /** Positive Unix timestamp in seconds. */
  expiresAt: number;
  tcapProgramId?: PublicKey;
};

const PERMIT_ADDRESSES = ["owner", "source", "config", "assetEntry", "mint", "tokenProgram", "target", "vault", "fundingRoot"] as const;

export type SignedTcapDepositPermit = {
  terms: Record<typeof PERMIT_ADDRESSES[number], string> & {
    route: TcapDepositPermitTerms["route"];
    amountBaseUnits: string;
    fundingNoteCommitment: string;
    expiresAt: number;
  };
  ownerSignatureB64: string;
};

function exactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** Decode a signed permit from application JSON, using the deployment's trusted program ID. */
export function readSignedTcapDepositPermit(value: unknown, tcapProgramId = GPRU_TCAP_PROGRAM_ID) {
  if (!exactRecord(value, ["terms", "ownerSignatureB64"])
      || !exactRecord(value.terms, ["route", ...PERMIT_ADDRESSES, "amountBaseUnits", "fundingNoteCommitment", "expiresAt"])) {
    throw new Error("Invalid signed TCAP deposit permit");
  }
  const { route, amountBaseUnits, fundingNoteCommitment, expiresAt } = value.terms;
  if ((route !== "native" && route !== "channel") || typeof amountBaseUnits !== "string"
      || !/^[1-9]\d{0,19}$/.test(amountBaseUnits) || typeof expiresAt !== "number"
      || typeof fundingNoteCommitment !== "string" || !/^[0-9a-f]{64}$/.test(fundingNoteCommitment)
      || typeof value.ownerSignatureB64 !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(value.ownerSignatureB64)) {
    throw new Error("Invalid signed TCAP deposit permit");
  }
  const addresses = Object.fromEntries(PERMIT_ADDRESSES.map(name => {
    const address = (value.terms as Record<string, unknown>)[name];
    if (typeof address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new Error("Invalid TCAP deposit permit address");
    const key = new PublicKey(address);
    if (key.toBase58() !== address || key.equals(PublicKey.default)) throw new Error("Invalid TCAP deposit permit address");
    return [name, key];
  })) as Record<typeof PERMIT_ADDRESSES[number], PublicKey>;
  const terms: TcapDepositPermitTerms = { ...addresses, route, amountBaseUnits: BigInt(amountBaseUnits), fundingNoteCommitment, expiresAt, tcapProgramId };
  const ownerSignature = Buffer.from(value.ownerSignatureB64, "base64");
  if (ownerSignature.toString("base64") !== value.ownerSignatureB64) throw new Error("Invalid TCAP deposit permit signature encoding");
  const permit = verifyOwnerPermit(terms, ownerSignature);
  return { terms, ownerSignature, permit };
}

/** Encode the detached wallet approval for a Receiver or application request. */
export function encodeSignedTcapDepositPermit(terms: TcapDepositPermitTerms, ownerSignature: Uint8Array): SignedTcapDepositPermit {
  verifyOwnerPermit(terms, ownerSignature);
  const addresses = Object.fromEntries(PERMIT_ADDRESSES.map(name => [name, terms[name].toBase58()])) as
    Record<typeof PERMIT_ADDRESSES[number], string>;
  return { terms: { route: terms.route, ...addresses, amountBaseUnits: terms.amountBaseUnits.toString(),
    fundingNoteCommitment: canonicalFundingFieldHex(terms.fundingNoteCommitment, "Funding note commitment"), expiresAt: terms.expiresAt },
  ownerSignatureB64: Buffer.from(ownerSignature).toString("base64") };
}

function u64(value: bigint): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}

/** Derive the TCAP delegate and the exact UTF-8 message for wallet approval. */
export function createTcapDepositPermit(terms: TcapDepositPermitTerms) {
  const {
    route, owner, source, config, assetEntry, mint, tokenProgram, target, vault, fundingRoot,
    amountBaseUnits, fundingNoteCommitment, expiresAt, tcapProgramId = GPRU_TCAP_PROGRAM_ID,
  } = terms;
  if ((route !== "native" && route !== "channel")
      || typeof amountBaseUnits !== "bigint" || amountBaseUnits <= 0n || amountBaseUnits > MAX_U64
      || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error("Invalid TCAP deposit permit terms");
  }
  if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !(route === "native" && tokenProgram.equals(TOKEN_2022_PROGRAM_ID))) {
    throw new Error("Unsupported token program for the TCAP deposit permit");
  }
  const note = Buffer.from(canonicalFundingFieldHex(fundingNoteCommitment, "Funding note commitment"), "hex");
  const [delegate] = PublicKey.findProgramAddressSync([DELEGATE_SEED, owner.toBuffer(), source.toBuffer(), note], tcapProgramId);
  const args = Buffer.concat([u64(amountBaseUnits), note, u64(BigInt(expiresAt))]);
  const digest = Buffer.from(sha256(Buffer.concat([
    PERMIT_DOMAIN, tcapProgramId.toBuffer(), Buffer.from([route === "native" ? 0 : 1]),
    ...[config, owner, source, assetEntry, mint, tokenProgram, target, vault, fundingRoot, delegate].map(key => key.toBuffer()),
    args,
  ])));
  const message = Buffer.from(MESSAGE_PREFIX + new PublicKey(digest).toBase58(), "utf8");
  return { tcapProgramId, delegate, digest, message, args };
}

/** Build the owner-signed SPL approval for the exact deposit amount. */
export function buildTcapDepositAllowance(terms: TcapDepositPermitTerms, decimals: number): TransactionInstruction {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new Error("Invalid token mint decimals");
  const { delegate } = createTcapDepositPermit(terms);
  return createApproveCheckedInstruction(
    terms.source, terms.mint, delegate, terms.owner, terms.amountBaseUnits, decimals, [], terms.tokenProgram,
  );
}

/** The optional SPL approval is submitted immediately by the token owner. */
export function buildTcapDepositAllowanceTransaction(terms: TcapDepositPermitTerms, decimals: number, context: SenderFundingBlockhashContext) {
  const { blockhash, lastValidBlockHeight } = assertSenderFundingBlockhashContext(context);
  return new Transaction({ feePayer: terms.owner, blockhash, lastValidBlockHeight }).add(buildTcapDepositAllowance(terms, decimals));
}

/** Verify the signed SPL approval and any wallet-added Compute Budget settings. */
export function assertSignedTcapDepositAllowanceTransaction(
  wire: Uint8Array, terms: TcapDepositPermitTerms, decimals: number, context: SenderFundingBlockhashContext,
) {
  const { blockhash, lastValidBlockHeight } = assertSenderFundingBlockhashContext(context);
  const expectedApproval = buildTcapDepositAllowance(terms, decimals);
  const bytes = Buffer.from(wire);
  const signed = Transaction.from(bytes);
  if (signed.recentBlockhash !== blockhash) {
    throw new Error("Signed SPL allowance blockhash differs from the issued blockhash");
  }
  const approvals = signed.instructions.filter(instruction => instruction.programId.equals(expectedApproval.programId));
  const [approval] = approvals;
  if (!signed.feePayer?.equals(terms.owner) || signed.signatures.length !== 1
      || !approval || approvals.length !== 1 || !approval.data.equals(expectedApproval.data)
      || approval.keys.length !== expectedApproval.keys.length
      || approval.keys.some(({ pubkey }, index) => !pubkey.equals(expectedApproval.keys[index]!.pubkey))) {
    throw new Error("Signed SPL allowance differs from the TCAP deposit permit");
  }

  const budget = signed.instructions.filter(instruction => instruction !== approval);
  if (walletComputeBudgetError(budget)) {
    throw new Error("Signed SPL allowance contains invalid extra instructions");
  }

  // Wallets may recompile the legacy message using a different static account order.
  const actualMessage = signed.compileMessage();
  const expectedMessage = new Transaction({ feePayer: terms.owner, blockhash, lastValidBlockHeight })
    .add(expectedApproval, ...budget).compileMessage();
  const expectedIndexes = new Map(expectedMessage.accountKeys.map((key, index) => [key.toBase58(), index]));
  const rolesDiffer = actualMessage.accountKeys.some((key, index) => {
    const address = key.toBase58();
    const expectedIndex = expectedIndexes.get(address);
    if (expectedIndex === undefined) return true;
    expectedIndexes.delete(address);
    return actualMessage.isAccountSigner(index) !== expectedMessage.isAccountSigner(expectedIndex)
      || actualMessage.isAccountWritable(index) !== expectedMessage.isAccountWritable(expectedIndex);
  });
  if (rolesDiffer || expectedIndexes.size !== 0 || !signed.serialize().equals(bytes)) {
    throw new Error("Signed SPL allowance differs from the TCAP deposit permit");
  }
  return signed;
}

/** Check whether the owned source account has enough balance and delegated authority for this deposit. */
export async function readTcapDepositAllowance(
  connection: Pick<Connection, "getAccountInfoAndContext">,
  terms: TcapDepositPermitTerms,
) {
  const { delegate } = createTcapDepositPermit(terms);
  const { context, value } = await connection.getAccountInfoAndContext(terms.source, "confirmed");
  if (!value) throw new Error("TCAP deposit permit source account is missing");
  const account = unpackAccount(terms.source, value, terms.tokenProgram);
  if (!account.owner.equals(terms.owner) || !account.mint.equals(terms.mint) || !account.isInitialized) {
    throw new Error("Invalid TCAP deposit permit source");
  }
  return {
    slot: context.slot,
    delegate,
    currentDelegate: account.delegate,
    balanceBaseUnits: account.amount,
    allowanceBaseUnits: account.delegatedAmount,
    ready: !account.isFrozen && account.amount >= terms.amountBaseUnits
      && account.delegate?.equals(delegate) === true && account.delegatedAmount >= terms.amountBaseUnits,
  };
}

/** Get an allowance transaction only if the exact note's delegate still needs approval. */
export async function prepareTcapDepositAllowance(
  connection: Pick<Connection, "getAccountInfoAndContext" | "getLatestBlockhashAndContext">,
  terms: TcapDepositPermitTerms,
) {
  if ((await readTcapDepositAllowance(connection, terms)).ready) return null;
  const { context, value } = await connection.getLatestBlockhashAndContext("confirmed");
  return assertSenderFundingBlockhashContext({
    blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight, contextSlot: context.slot,
  });
}

/** Relay a wallet-signed ApproveChecked immediately and confirm the expected allowance. */
export async function submitTcapDepositAllowance(
  connection: Pick<Connection, "getAccountInfoAndContext" | "sendRawTransaction" | "getSignatureStatuses">,
  wire: Uint8Array,
  terms: TcapDepositPermitTerms,
  decimals: number,
  context: SenderFundingBlockhashContext,
) {
  assertSignedTcapDepositAllowanceTransaction(wire, terms, decimals, context);
  const signature = await connection.sendRawTransaction(Buffer.from(wire), {
    skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: context.contextSlot, maxRetries: 3,
  });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    if (status?.err) throw new Error("TCAP deposit allowance was rejected on chain");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      if ((await readTcapDepositAllowance(connection, terms)).ready) return { signature };
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("TCAP deposit allowance confirmation is pending");
}

/** The two instructions must remain adjacent in the sponsored transaction. */
export function buildTcapDepositPermitInstructions(
  terms: TcapDepositPermitTerms,
  ownerSignature: Uint8Array,
  feePayer: PublicKey,
): [TransactionInstruction, TransactionInstruction] {
  const { tcapProgramId, message, args, delegate } = verifyOwnerPermit(terms, ownerSignature);
  const publicKey = terms.owner.toBytes();
  const signature = Ed25519Program.createInstructionWithPublicKey({ publicKey, message, signature: ownerSignature });
  const name = terms.route === "native" ? "tcap_fund_with_permit_v1" : "fund_private_channel_with_permit_v1";
  // The funding root is writable: its last history entry carries the funded leaf so
  // the program can refuse a replay of the previous deposit.
  const writable = new Set([0, 3, 4, 5, 8]);
  const accounts = [
    feePayer, terms.config, terms.assetEntry, terms.target, terms.source, terms.vault, terms.mint,
    terms.tokenProgram, terms.fundingRoot, delegate, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram.programId,
  ];
  const deposit = new TransactionInstruction({
    programId: tcapProgramId,
    keys: accounts.map((pubkey, index) => ({ pubkey, isSigner: index === 0, isWritable: writable.has(index) })),
    data: Buffer.concat([Buffer.from(sha256(Buffer.from("global:" + name))).subarray(0, 8), args]),
  });
  return [signature, deposit];
}

function verifyOwnerPermit(terms: TcapDepositPermitTerms, ownerSignature: Uint8Array) {
  const permit = createTcapDepositPermit(terms);
  if (!(ownerSignature instanceof Uint8Array) || ownerSignature.length !== 64
      || !ed25519.verify(ownerSignature, permit.message, terms.owner.toBytes(), { zip215: false })) {
    throw new Error("Invalid owner signature for the TCAP deposit permit");
  }
  return permit;
}

/** Fetch the payer transaction's recent blockhash only after verifying the detached wallet approval. */
export async function prepareTcapDepositPermitTransaction(
  connection: Pick<Connection, "getLatestBlockhashAndContext">,
  terms: TcapDepositPermitTerms,
  ownerSignature: Uint8Array,
  feePayer: PublicKey,
) {
  const instructions = buildTcapDepositPermitInstructions(terms, ownerSignature, feePayer);
  if (terms.expiresAt <= Math.floor(Date.now() / 1000)) throw new Error("TCAP deposit permit expired");
  const { context, value } = await connection.getLatestBlockhashAndContext("confirmed");
  const blockhashContext = assertSenderFundingBlockhashContext({
    blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight, contextSlot: context.slot,
  });
  const transaction = new Transaction({
    feePayer, blockhash: blockhashContext.blockhash, lastValidBlockHeight: blockhashContext.lastValidBlockHeight,
  }).add(...instructions);
  return { transaction, blockhashContext };
}

/** Read the authoritative expiry clock at finalized commitment. */
export async function readFinalizedTcapDepositPermitState(
  connection: Pick<Connection, "getAccountInfoAndContext">,
  terms: TcapDepositPermitTerms,
) {
  const { context, value: clock } = await connection.getAccountInfoAndContext(SYSVAR_CLOCK_PUBKEY, "finalized");
  if (!clock || clock.data.length !== 40 || clock.data.readBigUInt64LE(0) !== BigInt(context.slot)) {
    throw new Error("Finalized TCAP deposit permit clock is unavailable");
  }
  const clockUnixTimestamp = clock.data.readBigInt64LE(32);
  if (clockUnixTimestamp <= 0n) throw new Error("Invalid finalized TCAP deposit permit clock");
  return { slot: context.slot, expired: clockUnixTimestamp >= BigInt(terms.expiresAt) };
}

/** A finalized transaction invoking this permit with its exact accounts and data. */
export type TcapDepositPermitRedemption = {
  signature: string; slot: number; args: Buffer; accounts: PublicKey[];
};

/**
 * Find a finalized redemption without any per-deposit account. The permit binds the
 * funding root, so candidates are the finalized transactions that wrote that root,
 * and each one is matched against the exact permit instruction.
 */
export async function findTcapDepositPermitRedemption(
  connection: Pick<Connection, "getSignaturesForAddress" | "getTransaction">,
  terms: TcapDepositPermitTerms,
  ownerSignature: Uint8Array,
): Promise<TcapDepositPermitRedemption | null> {
  const [, deposit] = buildTcapDepositPermitInstructions(terms, ownerSignature, terms.owner);
  const history = await connection.getSignaturesForAddress(terms.fundingRoot, { limit: 200 }, "finalized");
  for (const item of history) {
    if (item.err !== null) continue;
    const confirmed = await connection.getTransaction(item.signature, { commitment: "finalized", maxSupportedTransactionVersion: 1 });
    if (!confirmed || confirmed.meta?.err !== null) continue;
    const keys = confirmed.transaction.message.getAccountKeys({ accountKeysFromLookups: confirmed.meta.loadedAddresses });
    for (const instruction of confirmed.transaction.message.compiledInstructions) {
      if (keys.get(instruction.programIdIndex)?.equals(deposit.programId) !== true
          || !Buffer.from(instruction.data).equals(deposit.data)) continue;
      const accounts = instruction.accountKeyIndexes.map(index => keys.get(index));
      if (accounts.some(account => account === undefined)) continue;
      return {
        signature: item.signature, slot: confirmed.slot,
        args: Buffer.from(instruction.data).subarray(8), accounts: accounts as PublicKey[],
      };
    }
  }
  return null;
}
