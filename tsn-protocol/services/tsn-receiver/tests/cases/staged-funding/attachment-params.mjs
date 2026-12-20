import { signedPermitFixture } from "../contracts/funding-permit-fixture.mjs";

/** Build a permit for the tests that still exercise the retired attachment operation. */
export function attachmentParams(work, permitTerms = {}) {
  return { id: work.id, expectedVersion: work.stateVersion,
    authorizationPayloadCommitment: work.payloadCommitment,
    senderFundingDepositPermit: signedPermitFixture({ expiresAt: 2_000_000_000, ...permitTerms }) };
}
