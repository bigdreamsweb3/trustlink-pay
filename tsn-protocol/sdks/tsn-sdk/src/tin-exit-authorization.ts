import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { TSN_CANONICAL_DOMAIN_DISPLAY } from "./canonical-message.js";
import { GPRU_TIN_DEBIT_FIELD_V1, GPRU_TIN_DEBIT_SUBORDER_V1, tinDebitDecimalV1, tinDebitHexV1 } from "./gpru/tin-debit-opening.js";
import type { TinBalanceWallet } from "./tin-owner-balance.js";

const MAX_U64 = (1n << 64n) - 1n;
const MAX_BALANCE = (1n << 128n) - 1n;
const MAX_TIMESTAMP = 253402300799n;
const MAX_APPROVAL_SECONDS = 240;
const MAX_EXECUTION_SLOTS = 2000n;

export type TinExitApprovalV1 = {
  senderTin: string;
  routeKeyCommitment: string;
  tokenId: number;
  tokenMintAddress: string;
  tokenProgram: string;
  tokenDecimals: number;
  amountBaseUnits: string;
  destinationOwner: string;
  destinationTokenAccount: string;
  ownerSequence: string;
  previousMemoCommitment: string;
  balance: string;
  blinding: string;
  deploymentCommitment: string;
  nonce: string;
  validAfterSlot: string;
  expiresAtSlot: string;
  expiresAt: string;
};

export type SignedTinExitApprovalV1 = { ownerPublicKey: string; signature: string };

const APPROVAL_FIELDS = [
  "senderTin", "routeKeyCommitment", "tokenId", "tokenMintAddress", "tokenProgram", "tokenDecimals", "amountBaseUnits",
  "destinationOwner", "destinationTokenAccount", "ownerSequence", "previousMemoCommitment", "balance", "blinding",
  "deploymentCommitment", "nonce", "validAfterSlot", "expiresAtSlot", "expiresAt",
] as const satisfies readonly (keyof TinExitApprovalV1)[];

/** Generate a fresh nonzero canonical field element for one private exit request. */
export function createTinExitNonceV1(): string {
  const random = new Uint8Array(32);
  try {
    let nonce: string;
    do {
      globalThis.crypto.getRandomValues(random);
      random[0] &= 63;
      nonce = bytesToHex(random);
    } while (BigInt(`0x${nonce}`) === 0n || BigInt(`0x${nonce}`) >= GPRU_TIN_DEBIT_FIELD_V1);
    return nonce;
  } finally {
    random.fill(0);
  }
}

/** Build the private, wallet-readable approval. Keep the inputs off chain. */
export function buildTinExitApprovalMessageV1(approval: TinExitApprovalV1): Uint8Array {
  if (!approval || typeof approval !== "object" || Object.keys(approval).length !== APPROVAL_FIELDS.length
      || APPROVAL_FIELDS.some(field => !Object.hasOwn(approval, field))) throw new Error("Exit approval has an unsupported field set");
  if (typeof approval.senderTin !== "string" || approval.senderTin.length !== 10 || !/^[0-9]{10}$/.test(approval.senderTin)) {
    throw new Error("Sender TIN must be ten digits");
  }
  if (!Number.isInteger(approval.tokenId) || approval.tokenId <= 0 || approval.tokenId > 0xffff_ffff) {
    throw new Error("Exit token ID must be a positive u32");
  }
  if (!Number.isInteger(approval.tokenDecimals) || approval.tokenDecimals < 0 || approval.tokenDecimals > 18) {
    throw new Error("Exit token decimals must be an integer from 0 through 18");
  }
  if ([approval.tokenMintAddress, approval.tokenProgram, approval.destinationOwner].some(address =>
    typeof address !== "string" || address.length < 32 || address.length > 44)) {
    throw new Error("Exit mint, wallet and token program must use supported canonical addresses");
  }
  const mint = new PublicKey(approval.tokenMintAddress);
  const tokenProgram = new PublicKey(approval.tokenProgram);
  const destinationOwner = new PublicKey(approval.destinationOwner);
  if (mint.toBase58() !== approval.tokenMintAddress || destinationOwner.toBase58() !== approval.destinationOwner
      || tokenProgram.toBase58() !== approval.tokenProgram
      || (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID))) {
    throw new Error("Exit mint, wallet and token program must use supported canonical addresses");
  }
  const destination = getAssociatedTokenAddressSync(mint, destinationOwner, true, tokenProgram).toBase58();
  if (destination !== approval.destinationTokenAccount) throw new Error("Exit destination is not the wallet's associated token account");

  const amount = tinDebitDecimalV1(approval.amountBaseUnits, "Exit amount", MAX_U64, true);
  const balance = tinDebitDecimalV1(approval.balance, "Sender balance", MAX_BALANCE, true);
  if (balance < amount) throw new Error("Insufficient TIN balance");
  tinDebitDecimalV1(approval.blinding, "Sender balance blinding", GPRU_TIN_DEBIT_SUBORDER_V1 - 1n);
  tinDebitDecimalV1(approval.ownerSequence, "Sender head sequence", MAX_U64, true);
  tinDebitHexV1(approval.routeKeyCommitment, "Sender route key commitment", false, true);
  tinDebitHexV1(approval.previousMemoCommitment, "Predecessor Memo commitment", true, true);
  tinDebitHexV1(approval.deploymentCommitment, "Exit deployment commitment", true, true);
  const nonce = tinDebitHexV1(approval.nonce, "Exit nonce", true, true);
  const startSlot = tinDebitDecimalV1(approval.validAfterSlot, "Exit valid-after slot", MAX_U64);
  const endSlot = tinDebitDecimalV1(approval.expiresAtSlot, "Exit expiry slot", MAX_U64);
  if (endSlot < startSlot || endSlot - startSlot > MAX_EXECUTION_SLOTS) throw new Error("Exit approval slot interval is invalid");
  const expiry = Number(tinDebitDecimalV1(approval.expiresAt, "Exit expiry", MAX_TIMESTAMP, true));

  const opening = utf8ToBytes([
    "TSN_TIN_EXIT_OPENING_V1", approval.routeKeyCommitment, approval.tokenId, approval.ownerSequence,
    approval.previousMemoCommitment, approval.balance, approval.blinding, nonce,
  ].join("\n"));
  const openingDigest = bytesToHex(sha256(opening));
  opening.fill(0);
  const nonceBytes = utf8ToBytes(`TSN_TIN_EXIT_NONCE_V1\n${nonce}`);
  const nonceCommitment = bytesToHex(sha256(nonceBytes));
  nonceBytes.fill(0);
  const scale = 10n ** BigInt(approval.tokenDecimals);
  const fraction = (amount % scale).toString().padStart(approval.tokenDecimals, "0").replace(/0+$/, "");
  const displayAmount = fraction ? `${amount / scale}.${fraction}` : (amount / scale).toString();
  return utf8ToBytes([
    "TSN TIN Public Wallet Payout Approval", "---", "Action: TIN Exit",
    "Purpose: Pay the public wallet and share this sender balance opening with TSN Node",
    `Sender TIN: ${approval.senderTin}`, `Asset ID: ${approval.tokenId}`, `Token Mint: ${approval.tokenMintAddress}`,
    `Token Program: ${approval.tokenProgram}`, `Token Decimals: ${approval.tokenDecimals}`,
    `Amount: ${displayAmount}`, `Amount Base Units: ${approval.amountBaseUnits}`,
    `Destination Wallet: ${approval.destinationOwner}`, `Destination Token Account: ${destination}`,
    `Sender Head Sequence: ${approval.ownerSequence}`, `Predecessor Memo Commitment: ${approval.previousMemoCommitment}`,
    `Opening Digest: ${openingDigest}`, `Deployment Commitment: ${approval.deploymentCommitment}`,
    `Nonce Commitment: ${nonceCommitment}`, `Valid After Slot: ${startSlot}`, `Expires At Slot: ${endSlot}`,
    `Expires: ${new Date(expiry * 1000).toISOString()}`,
    `Domain: ${TSN_CANONICAL_DOMAIN_DISPLAY}`,
  ].join("\n"));
}

/** Request local wallet consent and verify the returned signature. */
export async function signTinExitApprovalV1(approval: TinExitApprovalV1, wallet: TinBalanceWallet): Promise<SignedTinExitApprovalV1> {
  const message = buildTinExitApprovalMessageV1(approval);
  let signature: Uint8Array | undefined;
  try {
    const now = Math.floor(Date.now() / 1000);
    const expiry = Number(approval.expiresAt);
    if (expiry <= now || expiry - now > MAX_APPROVAL_SECONDS) throw new Error("Exit approval expiry is outside its validity interval");
    const owner = new PublicKey(typeof wallet.publicKey === "string" ? wallet.publicKey : wallet.publicKey.toBase58()).toBytes();
    const result = await wallet.signMessage(message, "utf8");
    signature = new Uint8Array("signature" in result ? result.signature : result);
    const current = new PublicKey(typeof wallet.publicKey === "string" ? wallet.publicKey : wallet.publicKey.toBase58()).toBytes();
    if (!nacl.verify(owner, current) || signature.length !== 64
        || !nacl.sign.detached.verify(message, signature, owner)) throw new Error("Exit approval signature is not from the connected owner");
    if (expiry <= Math.floor(Date.now() / 1000)) throw new Error("Exit approval expired while signing");
    return { ownerPublicKey: bytesToHex(owner), signature: bytesToHex(signature) };
  } finally {
    message.fill(0);
    signature?.fill(0);
  }
}
