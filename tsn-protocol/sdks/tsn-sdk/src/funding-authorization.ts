import { PublicKey } from "@solana/web3.js";
import { Buffer } from "buffer";
import { type FundingNoteV1, assertFundingNoteV1 } from "./gpru/funding-note.js";
import { parsePaymentIntentMessage } from "./canonical-message.js";
import { GPRU_TCAP_PROGRAM_ID, type TcapGpruDepositAccounts } from "./tcap-gpru-credit.js";
import { createTcapDepositPermit, type TcapDepositPermitTerms } from "./tcap-deposit-permit.js";

export type TsnFundingDepositAccounts = Record<keyof TcapGpruDepositAccounts, string>;

/** Build permit terms before submitting the signed intent to Node. */
export function createTsnFundingDepositPermit(params: {
  senderWallet: string;
  tokenMintAddress: string;
  senderAuthorizationMessage: string;
  fundingNote: FundingNoteV1;
  amountBaseUnits: string | bigint;
  depositAccounts: TsnFundingDepositAccounts;
  expiresAt: number;
  tcapProgramId?: PublicKey;
}) {
  const note = assertFundingNoteV1(params.fundingNote);
  const signed = parsePaymentIntentMessage(params.senderAuthorizationMessage);
  const amount = BigInt(params.amountBaseUnits);
  if (amount <= 0n || amount > 0xffff_ffff_ffff_ffffn
      || amount.toString() !== signed.amountBaseUnits.toString()
      || signed.fundingNoteCommitment !== note.commitment
      || signed.tokenMintAddress !== params.tokenMintAddress
      || signed.recipientTin.length === 0
      || !Number.isSafeInteger(params.expiresAt) || params.expiresAt <= Math.floor(Date.now() / 1000)
      || params.expiresAt > Math.floor(signed.expires.getTime() / 1000)) {
    throw new Error("TCAP_DEPOSIT_PERMIT_DIFFERS_FROM_SIGNED_PAYMENT");
  }

  const names: readonly (keyof TcapGpruDepositAccounts)[] = [
    "depositor", "tcapProgramId", "config", "assetEntry", "reserveState", "source", "vault", "mint", "tokenProgram", "fundingRootAccount",
  ];
  if (!params.depositAccounts || Object.keys(params.depositAccounts).length !== names.length) {
    throw new Error("TCAP_DEPOSIT_ACCOUNTS_INVALID");
  }
  const accounts = Object.fromEntries(names.map(name => {
    const value = params.depositAccounts[name];
    try {
      const key = new PublicKey(value);
      if (typeof value !== "string" || key.toBase58() !== value || key.equals(PublicKey.default)) throw new Error();
      return [name, key];
    } catch {
      throw new Error("TCAP_DEPOSIT_ACCOUNTS_INVALID");
    }
  })) as TcapGpruDepositAccounts;

  const programId = params.tcapProgramId ?? GPRU_TCAP_PROGRAM_ID;
  const [config] = PublicKey.findProgramAddressSync([Buffer.from("tcap:global-config:v1")], programId);
  const [registry] = PublicKey.findProgramAddressSync([Buffer.from("tcap:asset-registry:v1")], programId);
  const [assetEntry] = PublicKey.findProgramAddressSync([
    Buffer.from("tcap:asset-entry:v1"), registry.toBuffer(), accounts.tokenProgram.toBuffer(), accounts.mint.toBuffer(),
  ], programId);
  const [fundingRoot] = PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1")], programId);
  if (!accounts.depositor.equals(new PublicKey(params.senderWallet))
      || !accounts.mint.equals(new PublicKey(params.tokenMintAddress))
      || !accounts.tcapProgramId.equals(programId)
      || !accounts.config.equals(config) || !accounts.assetEntry.equals(assetEntry)
      || !accounts.fundingRootAccount.equals(fundingRoot)) {
    throw new Error("TCAP_DEPOSIT_ACCOUNTS_DIFFERS_FROM_SIGNED_PAYMENT");
  }

  const terms: TcapDepositPermitTerms = {
    route: "native", owner: accounts.depositor, source: accounts.source, config: accounts.config,
    assetEntry: accounts.assetEntry, mint: accounts.mint, tokenProgram: accounts.tokenProgram,
    target: accounts.reserveState, vault: accounts.vault, fundingRoot: accounts.fundingRootAccount,
    amountBaseUnits: amount, fundingNoteCommitment: note.commitment, expiresAt: params.expiresAt, tcapProgramId: programId,
  };
  return { terms, permit: createTcapDepositPermit(terms) };
}
