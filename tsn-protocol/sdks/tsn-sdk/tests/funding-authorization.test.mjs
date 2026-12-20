import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { createPaymentAuthorization, buildPaymentAuthorizationIntentRequest } from "../dist/payment-authorization.js";
import { createFundingNoteV1 } from "../dist/gpru/funding-note.js";
import { createTsnFundingDepositPermit } from "../dist/funding-authorization.js";
import { buildTcapDepositPermitInstructions, readSignedTcapDepositPermit } from "../dist/tcap-deposit-permit.js";
import { GPRU_TCAP_PROGRAM_ID } from "../dist/tcap-gpru-credit.js";

function fixture() {
  const wallet = Keypair.fromSeed(new Uint8Array(32).fill(1)), key = value => new PublicKey(new Uint8Array(32).fill(value));
  const mint = key(2), tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), program = GPRU_TCAP_PROGRAM_ID;
  const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, program)[0];
  const registry = pda(Buffer.from("tcap:asset-registry:v1"));
  const accounts = { depositor: wallet.publicKey, tcapProgramId: program, config: pda(Buffer.from("tcap:global-config:v1")),
    assetEntry: pda(Buffer.from("tcap:asset-entry:v1"), registry.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()),
    reserveState: key(3), source: key(4), vault: key(5), mint, tokenProgram, fundingRootAccount: pda(Buffer.from("tcap:funding-root:v1")) };
  const note = createFundingNoteV1();
  const authorization = createPaymentAuthorization({ senderWallet: wallet.publicKey.toBase58(), senderIdentity: wallet.publicKey.toBase58(),
    receiverIdentity: "tin:1234567890", tokenMintAddress: mint.toBase58(), tokenDecimals: 6, amount: "1.25", senderFeeAmount: "0",
    totalTokenRequiredUi: 1.25, fundingNoteCommitment: note.commitment });
  const expiresAt = Math.floor(Date.parse(authorization.expiresAt) / 1000) - 10;
  const { terms, permit } = createTsnFundingDepositPermit({ senderWallet: wallet.publicKey.toBase58(), tokenMintAddress: mint.toBase58(),
    senderAuthorizationMessage: authorization.message, fundingNote: note, amountBaseUnits: "1250000", depositAccounts: accounts, expiresAt });
  const ownerSignature = nacl.sign.detached(permit.message, wallet.secretKey);
  const request = buildPaymentAuthorizationIntentRequest({ paymentId: "original-payment", recipientHash: "ab".repeat(32), recipientTin: "1234567890",
    tokenMintAddress: mint.toBase58(), tokenDecimals: 6, senderWallet: wallet.publicKey.toBase58(), senderAuthorizationMessage: authorization.message,
    senderAuthorizationSignature: "owner-message-signature", senderAuthorizationNonce: authorization.nonce, senderAuthorizationIssuedAt: authorization.issuedAt,
    senderAuthorizationExpiresAt: authorization.expiresAt, senderFundingMode: "tcap_funded_note_v1", fundingNote: note, amount: "1.25",
    senderFundingDepositPermit: { terms: { ...terms, owner: terms.owner.toBase58(), source: terms.source.toBase58(), config: terms.config.toBase58(),
      assetEntry: terms.assetEntry.toBase58(), mint: terms.mint.toBase58(), tokenProgram: terms.tokenProgram.toBase58(), target: terms.target.toBase58(),
      vault: terms.vault.toBase58(), fundingRoot: terms.fundingRoot.toBase58(), amountBaseUnits: "1250000", expiresAt },
      ownerSignatureB64: Buffer.from(ownerSignature).toString("base64") } });
  return { wallet, note, authorization, accounts, terms, permit, ownerSignature, request };
}

test("bytecode-ready detached permit is bound to the one sender payment authorization", () => {
  const f = fixture();
  const signed = readSignedTcapDepositPermit(f.request.senderFundingDepositPermit);
  assert.equal(signed.terms.amountBaseUnits, 1250000n);
  assert.equal(signed.terms.fundingNoteCommitment, f.note.commitment);
  assert.equal(f.request.senderFundingDepositPermit.terms.ownerSignatureB64, Buffer.from(f.ownerSignature).toString("base64"));
  assert.equal("senderSignedFundingTransaction" in f.request || "senderFundingBlockhashContext" in f.request, false);
  assert.equal(f.request.fundingNote.secret, f.note.secret);
  const instructions = buildTcapDepositPermitInstructions(f.terms, f.ownerSignature, f.wallet.publicKey);
  assert.equal(instructions.length, 2);
  assert.equal(instructions[1].data.readBigUInt64LE(8), 1250000n);
});

test("permit creation rejects a payment for a different note, mint, wallet or expiry", () => {
  const f = fixture();
  for (const change of [
    { fundingNote: createFundingNoteV1() },
    { amountBaseUnits: "1250001" },
    { tokenMintAddress: new PublicKey(Buffer.alloc(32, 9)).toBase58() },
    { senderWallet: new PublicKey(Buffer.alloc(32, 9)).toBase58() },
    { expiresAt: Math.floor(Date.parse(f.authorization.expiresAt) / 1000) + 1 },
  ]) assert.throws(() => createTsnFundingDepositPermit({ senderWallet: f.wallet.publicKey.toBase58(),
    tokenMintAddress: f.request.tokenMintAddress, senderAuthorizationMessage: f.authorization.message,
    fundingNote: f.note, amountBaseUnits: "1250000", depositAccounts: f.accounts, expiresAt: f.terms.expiresAt, ...change }), /DIFFERS|DIFFERS_FROM/);
});

test("intent ingress refuses a permit signed by a different wallet or note", () => {
  const f = fixture();
  const changed = { ...f.request, senderFundingDepositPermit: { ...f.request.senderFundingDepositPermit,
    ownerSignatureB64: Buffer.from(fixture().ownerSignature).toString("base64") } };
  assert.throws(() => readSignedTcapDepositPermit(changed.senderFundingDepositPermit), /Invalid owner signature/);
});
