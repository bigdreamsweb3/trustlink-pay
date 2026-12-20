import { createPublicKey, sign } from "node:crypto";
import { caseEncodeFixtureBase58 as encodeFixtureBase58 } from "../contracts/encode-fixture-base58.mjs";
import { fixtureNote, fixtureOwnerKey, permitKey, signedPermitFixture } from "../contracts/funding-permit-fixture.mjs";

/** Synthetic owner message signature; no chain transaction is built or submitted. */
export function createAuthorization(paymentId = "synthetic-staged-payment", withPermit = true) {
  const wallet = encodeFixtureBase58(createPublicKey(fixtureOwnerKey).export({ format: "der", type: "spki" }).subarray(-32));
  const message = `Synthetic staged payment authorization ${paymentId}`;
  const permit = signedPermitFixture({ expiresAt: Math.floor(Date.parse(new Date(Date.now() + 900000).toISOString()) / 1000) });
  return { paymentId, recipientHash: "synthetic-recipient-hash", recipientTin: "1234567890",
    tokenMintAddress: permitKey(5), amount: 1, recipientAmount: 0.9, senderFeeAmount: 0.1,
    senderWallet: permit.terms.owner, senderAuthorizationMessage: message,
    senderAuthorizationSignature: sign(null, Buffer.from(message), fixtureOwnerKey).toString("base64"),
    senderAuthorizationNonce: `nonce-${paymentId}`, senderAuthorizationIssuedAt: new Date().toISOString(),
    senderAuthorizationExpiresAt: new Date(Date.now() + 900000).toISOString(), senderFundingMode: "tcap_funded_note_v1",
    fundingNote: { version: 1, secret: "00".repeat(31) + "01", blinding: "00".repeat(31) + "02", commitment: fixtureNote },
    ...(withPermit ? { senderFundingDepositPermit: permit } : {}) };
}
