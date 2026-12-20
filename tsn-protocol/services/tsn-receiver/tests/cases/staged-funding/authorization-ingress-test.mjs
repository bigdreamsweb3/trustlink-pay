import assert from "node:assert/strict";
import { createAuthorization } from "./create-authorization.mjs";

/** The current ingress admits the exact signed payment and detached deposit permit together. */
export function authorizationIngressTest(fixture) {
  const payload = createAuthorization();
  assert.doesNotThrow(fixture.contract.assertAuthorizedFundingIngress.bind(null, payload));
  assert.throws(fixture.contract.assertAuthorizedFundingIngress.bind(null, { ...payload, senderFundingDepositPermit: undefined }), /OWNER_SIGNED_TCAP_DEPOSIT_PERMIT_REQUIRED/);
  for (const change of [
    { senderFundingDepositPermit: {} },
    { senderFundingDepositPermit: { ...payload.senderFundingDepositPermit, ownerSignatureB64: "invalid" } },
    { senderFundingDepositPermit: { ...payload.senderFundingDepositPermit, terms: { ...payload.senderFundingDepositPermit.terms, owner: "11111111111111111111111111111111" } } },
    { senderSignedFundingTransaction: "premature-wire" },
    { senderFundingBlockhashContext: { blockhash: "11111111111111111111111111111112", lastValidBlockHeight: 150, contextSlot: 17 } },
  ]) assert.throws(fixture.contract.assertAuthorizedFundingIngress.bind(null, { ...payload, ...change }), /PERMIT|INVALID|OWNER_SIGNED/);
  assert.throws(fixture.contract.assertAuthorizedFundingIngress.bind(null, { ...payload, fundingNote: { ...payload.fundingNote, secret: "00".repeat(32) } }), /INVALID_FUNDED_NOTE_PRIVATE_OPENING/);
}
