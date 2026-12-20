import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";
import { signedPermitFixture, permitKey } from "../contracts/funding-permit-fixture.mjs";
import { createAuthorization } from "./create-authorization.mjs";

/** Ingress refuses an unsigned, changed, or misbound permit before storage. */
export async function attachmentGuardsTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work, payload } = await createReadyWork(context);
  const before = await readWork(context, work.id);
  const permit = payload.senderFundingDepositPermit;
  for (const bad of [undefined, null, {}, { ...permit, ownerSignatureB64: "changed" }, { ...permit, extra: true },
    { ...permit, terms: { ...permit.terms, owner: permitKey(44) } },
    { ...permit, terms: { ...permit.terms, target: permitKey(44) } },
    { ...permit, terms: { ...permit.terms, expiresAt: permit.terms.expiresAt - 1 } }]) {
    const invalid = { ...payload, senderFundingDepositPermit: bad };
    assert.throws(() => fixture.contract.assertAuthorizedFundingIngress(invalid), /PERMIT|SIGNATURE|INVALID/);
  }
  assert.throws(() => fixture.contract.assertAuthorizedFundingIngress(createAuthorization("no-permit", false)), /OWNER_SIGNED_TCAP_DEPOSIT_PERMIT_REQUIRED/);
  assert.deepEqual(await readWork(context, work.id), before);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  assert.deepEqual(context.nodeWakes, ["AUTHORIZED_FUNDING"]);
}
