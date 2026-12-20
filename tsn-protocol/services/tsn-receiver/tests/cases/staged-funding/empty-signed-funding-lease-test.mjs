import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createAuthorization } from "./create-authorization.mjs";

/** An ingress missing the detached permit is refused before it can enter either lease lane. */
export async function emptySignedFundingLeaseTest(fixture) {
  const context = createCaseDependencies(fixture);
  await assert.rejects(context.receive({ id: "unsigned-filter", kind: "AUTHORIZED_FUNDING",
    payload: createAuthorization("unsigned-filter", false) }), /OWNER_SIGNED_TCAP_DEPOSIT_PERMIT_REQUIRED/);
  assert.equal(await context.dependencies.workCollection.doc("unsigned-filter").get().then(snapshot => snapshot.exists), false);
}
