import { utils } from "@coral-xyz/anchor";
import { Transaction, type Connection, type Signer } from "@solana/web3.js";
import {
  assertSenderFundingBlockhashContext,
  type SenderFundingBlockhashContext,
} from "@trustlink/tsn-sdk/contracts";
import {
  buildTcapDepositPermitInstructions,
  type TcapDepositPermitTerms,
} from "@trustlink/tsn-sdk/tcap-deposit-permit";

export type SponsoredTcapDepositResult =
  | { status: "SIGNED"; wire: Buffer; signature: string; blockhashContext: SenderFundingBlockhashContext };

/**
 * Prepare an exact payer-signed funding transaction. No per-deposit account is
 * read or created; a repeated authorization is refused by TCAP's tail-leaf check.
 */
export async function prepareSponsoredTcapDeposit(
  connection: Pick<Connection, "getLatestBlockhashAndContext">,
  terms: TcapDepositPermitTerms,
  ownerSignature: Uint8Array,
  cranker: Signer,
): Promise<SponsoredTcapDepositResult> {
  const { expiresAt } = terms;
  const feePayer = cranker.publicKey;
  const instructions = buildTcapDepositPermitInstructions(terms, ownerSignature, feePayer);
  if (expiresAt <= Math.floor(Date.now() / 1000)) throw new Error("TCAP deposit permit expired");
  const { context, value } = await connection.getLatestBlockhashAndContext("confirmed");
  const blockhashContext = assertSenderFundingBlockhashContext({
    blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight, contextSlot: context.slot,
  });
  if (expiresAt <= Math.floor(Date.now() / 1000)) throw new Error("TCAP deposit permit expired");
  const transaction = new Transaction({
    feePayer, blockhash: blockhashContext.blockhash, lastValidBlockHeight: blockhashContext.lastValidBlockHeight,
  }).add(...instructions);
  transaction.sign(cranker);
  const wire = transaction.serialize();
  const signature = transaction.signature;
  if (!signature) throw new Error("TCAP funding transaction is missing the Cranker signature");
  return { status: "SIGNED", wire, signature: utils.bytes.bs58.encode(signature), blockhashContext };
}
