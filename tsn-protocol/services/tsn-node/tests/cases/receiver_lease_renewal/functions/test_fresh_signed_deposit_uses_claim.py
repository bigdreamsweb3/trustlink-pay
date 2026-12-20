from functools import partial
from unittest.mock import AsyncMock, Mock, call, patch

from server import runtime as server
from .f008_verify import verify


async def test_fresh_signed_deposit_uses_claim(self):
    self.work.update(kind="AUTHORIZED_FUNDING", fundingPhase="SIGNED_PERMIT")
    self.work["nodeLease"]["leaseId"] = self.work["id"]
    verify_work = AsyncMock(side_effect=partial(verify, self))
    request = AsyncMock(side_effect=self.request)
    actions = Mock()
    actions.attach_mock(verify_work, "verify")
    actions.attach_mock(request, "request")

    with patch.object(server, "receiver_request", request), patch.object(server, "_verify_receiver_work", verify_work):
        await server._process_receiver_work_with_lease(self.client, self.headers, self.work)

    self.assertEqual(actions.mock_calls[0], call.verify(self.work))
    renewals = [kwargs["json"] for method, _, kwargs in self.calls if method == "PUT"]
    self.assertGreaterEqual(len(renewals), 4)
    for renewal in renewals:
        self.assertEqual(renewal, {"id": self.work["id"], "owner": "mock-node", "expectedVersion": 12,
                                   "leaseId": self.work["id"], "leaseVersion": 12})
    reports = [kwargs["json"] for method, _, kwargs in self.calls if method == "PATCH"]
    self.assertEqual(len(reports), 1)
    self.assertEqual(reports[0]["expectedVersion"], 12)
    self.assertEqual(reports[0]["evidence"]["receiverLease"]["stateVersion"], 12)

