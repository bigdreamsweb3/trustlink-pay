import { Ed25519Program, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from "@solana/web3.js";
import type { ReceiverWork } from "../../contracts/models";
import { readSenderFundingDepositPermit, type SenderFundingDepositPermit } from "../../contracts/validation/sender-funding-deposit-permit";
import { verifiedPayloadForWork } from "../../contracts/verification/verified-payload-for-work";
import { TCAP } from "./configuration";
import { hash } from "./hash";
import { integer } from "./integer";
import { bytes } from "./bytes";
import type { parseReceiptInstructions } from "./parse-receipt-instructions";

/** Check the permit and its immediately following deposit in the same credit transaction. */
export function assertAtomicFundingInstructions(
  work: ReceiverWork, payer: PublicKey, transition: Record<string, any>,
  instructions: ReturnType<typeof parseReceiptInstructions>["instructions"],
) {
  const raw = verifiedPayloadForWork(work)?.senderFundingDepositPermit;
  const { terms, digest } = readSenderFundingDepositPermit(raw);
  const permit = raw as SenderFundingDepositPermit;
  if (transition.atomicDeposit !== true || digest !== work.fundingPermit?.digest
      || digest !== work.result?.permitDigest || terms.config !== transition.tcapConfig
      || terms.assetEntry !== transition.assetEntry || terms.target !== transition.reserveState
      || terms.fundingRoot !== transition.fundingRootAccount) {
    throw new Error("ATOMIC_FUNDING_RECEIPT_PERMIT_MISMATCH");
  }
  const [delegate] = PublicKey.findProgramAddressSync([
    Buffer.from("tcap:deposit-delegate:v1"), new PublicKey(terms.owner).toBuffer(),
    new PublicKey(terms.source).toBuffer(), bytes(terms.fundingNoteCommitment, 32),
  ], TCAP);
  const approval = Ed25519Program.createInstructionWithPublicKey({
    publicKey: new PublicKey(terms.owner).toBytes(), signature: Buffer.from(permit.ownerSignatureB64, "base64"),
    message: Buffer.from(`TrustLink Devnet TCAP deposit permit v1\n${new PublicKey(Buffer.from(digest, "hex")).toBase58()}`),
  });
  const accounts = [payer, ...[terms.config, terms.assetEntry, terms.target, terms.source, terms.vault,
    terms.mint, terms.tokenProgram, terms.fundingRoot].map(value => new PublicKey(value)), delegate,
    SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram.programId];
  const deposit = Buffer.concat([hash("global:tcap_fund_with_permit_v1").subarray(0, 8),
    integer(terms.amountBaseUnits, 8), bytes(terms.fundingNoteCommitment, 32), integer(terms.expiresAt, 8)]);
  const [actualApproval, actualDeposit] = instructions;
  if (!actualApproval?.program.equals(Ed25519Program.programId) || actualApproval.keys.length !== 0
      || !actualApproval.data.equals(approval.data) || !actualDeposit?.program.equals(TCAP)
      || !actualDeposit.data.equals(deposit) || actualDeposit.keys.length !== accounts.length
      || actualDeposit.keys.some((key, index) => !key.equals(accounts[index]))) {
    throw new Error("ATOMIC_FUNDING_RECEIPT_INSTRUCTIONS_MISMATCH");
  }
  return { accounts: [...accounts, Ed25519Program.programId, TCAP], writable: [3, 4, 5, 8, 9, 10].map(index => accounts[index]), permitDigest: digest };
}
