import { createHash, createPublicKey, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { TCAP } from "../../recovery/receipt-reconciliation/configuration";

const addresses = ["config", "owner", "source", "assetEntry", "mint", "tokenProgram", "target", "vault", "fundingRoot"] as const;
const termsKeys = [...addresses, "route", "amountBaseUnits", "fundingNoteCommitment", "expiresAt"];
const fundingScalarModulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const tokenPrograms = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

export type SenderFundingDepositPermit = {
  terms: Record<typeof addresses[number], string> & {
    route: "native";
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

export function readSenderFundingDepositPermit(value: unknown, tcapProgramId = TCAP) {
  if (!exactRecord(value, ["terms", "ownerSignatureB64"]) || !exactRecord(value.terms, termsKeys)) {
    throw new Error("OWNER_SIGNED_TCAP_DEPOSIT_PERMIT_REQUIRED");
  }
  const { terms, ownerSignatureB64 } = value;
  if (terms.route !== "native" || typeof terms.tokenProgram !== "string" || !tokenPrograms.has(terms.tokenProgram)
      || typeof terms.amountBaseUnits !== "string" || !/^[1-9]\d{0,19}$/.test(terms.amountBaseUnits)
      || BigInt(terms.amountBaseUnits) > (1n << 64n) - 1n
      || typeof terms.expiresAt !== "number" || !Number.isSafeInteger(terms.expiresAt) || terms.expiresAt <= 0
      || typeof terms.fundingNoteCommitment !== "string" || !/^[0-9a-f]{64}$/.test(terms.fundingNoteCommitment)
      || /^0+$/.test(terms.fundingNoteCommitment) || BigInt(`0x${terms.fundingNoteCommitment}`) >= fundingScalarModulus
      || typeof ownerSignatureB64 !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(ownerSignatureB64)) {
    throw new Error("INVALID_TCAP_DEPOSIT_PERMIT");
  }
  const keys = addresses.map(name => {
    const address = terms[name];
    if (typeof address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new Error("INVALID_TCAP_DEPOSIT_PERMIT");
    const key = new PublicKey(address);
    if (key.equals(PublicKey.default) || key.toBase58() !== address) throw new Error("INVALID_TCAP_DEPOSIT_PERMIT");
    return key.toBuffer();
  });
  const [, owner, source] = keys;
  const note = Buffer.from(terms.fundingNoteCommitment, "hex");
  const [delegate] = PublicKey.findProgramAddressSync([Buffer.from("tcap:deposit-delegate:v1"), owner, source, note], tcapProgramId);
  const amounts = Buffer.alloc(16);
  amounts.writeBigUInt64LE(BigInt(terms.amountBaseUnits), 0);
  amounts.writeBigUInt64LE(BigInt(terms.expiresAt), 8);
  const digest = createHash("sha256").update(Buffer.concat([
    Buffer.from("trustlink:devnet:tcap-deposit-permit:v1\0"), tcapProgramId.toBuffer(), Buffer.from([0]),
    ...keys, delegate.toBuffer(), amounts.subarray(0, 8), note, amounts.subarray(8),
  ])).digest();
  const signature = Buffer.from(ownerSignatureB64, "base64");
  const ownerKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), owner]), format: "der", type: "spki" });
  const message = Buffer.from(`TrustLink Devnet TCAP deposit permit v1\n${new PublicKey(digest).toBase58()}`);
  if (signature.toString("base64") !== ownerSignatureB64 || !verify(null, message, ownerKey, signature)) {
    throw new Error("INVALID_TCAP_DEPOSIT_PERMIT_SIGNATURE");
  }
  return { terms: terms as SenderFundingDepositPermit["terms"], digest: digest.toString("hex") };
}
