import assert from "node:assert/strict";
import { responseJson } from "./response-json.mjs";
import { requestJson } from "./request-json.mjs";
import { requireNodeService } from "./require-node-service.mjs";

/** Node lease route accepts only a signed-permit funding filter. */
export async function signedFundingFilterRouteTest(fixture) {
  const calls = [];
  const dependencies = { NextResponse: { json: responseJson }, requireService: requireNodeService.bind(null, calls),
    leaseForNode: async (_owner, _kinds, phase) => ({ id: "node-route", fundingPhase: phase ?? "SIGNED_PERMIT" }) };
  for (const body of [{}, { supportedKinds: ["SETTLEMENT"] },
    { supportedKinds: ["AUTHORIZED_FUNDING"], fundingPhase: "AUTHORIZATION" },
    { supportedKinds: ["AUTHORIZED_FUNDING"], fundingPhase: "SIGNED_PERMIT" }]) {
    const response = await fixture.postNodeWork(dependencies, { credential: "synthetic-node-credential", json: requestJson.bind(null, body) });
    if (body.fundingPhase === "SIGNED_PERMIT") assert.equal(response.status, 200);
    else { assert.equal(response.status, 400); assert.equal(response.data.error, "INVALID_NODE_FUNDING_FILTER"); }
  }
  assert.equal(calls.length, 4);
}
