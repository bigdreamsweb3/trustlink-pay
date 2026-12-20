import assert from "node:assert/strict";
import { createCaseDependencies } from "./create-case-dependencies.mjs";
import { createReadyWork } from "./create-ready-work.mjs";
import { readWork } from "./read-work.mjs";

/** An exact ingress replay keeps the stored permit; any replacement conflicts. */
export async function attachmentIdempotencyTest(fixture) {
  const context = createCaseDependencies(fixture);
  const { work, payload } = await createReadyWork(context);
  const before = await readWork(context, work.id);
  assert.deepEqual(await context.receive({ id: work.id, kind: "AUTHORIZED_FUNDING", payload }), before);
  const permit = payload.senderFundingDepositPermit;
  for (const changed of [
    { ...payload, senderFundingDepositPermit: { ...permit, ownerSignatureB64: "changed-owner-signature" } },
    { ...payload, senderFundingDepositPermit: { ...permit, terms: { ...permit.terms, amountBaseUnits: "2000000" } } },
    { ...payload, senderFundingDepositPermit: { ...permit, terms: { ...permit.terms, expiresAt: permit.terms.expiresAt + 1 } } },
    { ...payload, amount: 2 },
  ]) await assert.rejects(context.receive.bind(null, { id: work.id, kind: "AUTHORIZED_FUNDING", payload: changed }), /IDEMPOTENCY_CONFLICT|INVALID_TCAP_DEPOSIT_PERMIT|PERMIT/);
  assert.deepEqual(await readWork(context, work.id), before);
  assert.equal((await context.dependencies.workCollection.get()).docs.length, 1);
  assert.deepEqual(context.nodeWakes, ["AUTHORIZED_FUNDING"]);
}
