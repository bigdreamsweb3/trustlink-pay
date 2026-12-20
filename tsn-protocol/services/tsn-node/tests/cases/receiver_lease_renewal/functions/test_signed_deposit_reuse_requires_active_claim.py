from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from server import runtime as server


async def test_signed_deposit_reuse_requires_active_claim(self):
    self.work.update(kind="AUTHORIZED_FUNDING", fundingPhase="SIGNED_PERMIT")
    self.work["nodeLease"]["leaseId"] = self.work["id"]
    soon = (datetime.now(timezone.utc) + timedelta(seconds=5)).isoformat()
    cases = [
        ({}, {"expiresAt": soon}),
        ({}, {"expiresAt": "2026-11-26T23:59:59"}),
        ({}, {"expiresAt": "invalid"}),
        ({}, {"owner": "other-node"}),
        ({}, {"leaseId": "other-claim"}),
        ({}, {"version": 13}),
        ({"status": "RECEIVED"}, {}),
        ({"fundingPhase": "AUTHORIZATION"}, {}),
    ]
    verify_work = AsyncMock()
    renew = AsyncMock(side_effect=RuntimeError("LEASE_LOST"))
    with patch.object(server, "_renew_receiver_node_lease", renew), patch.object(server, "_verify_receiver_work", verify_work):
        for work_patch, lease_patch in cases:
            with self.subTest(work=work_patch, lease=lease_patch):
                renew.reset_mock()
                work = {**self.work, **work_patch, "nodeLease": {**self.work["nodeLease"], **lease_patch}}
                with self.assertRaisesRegex(RuntimeError, "LEASE_LOST"):
                    await server._process_receiver_work_with_lease(self.client, self.headers, work)
                renew.assert_awaited_once_with(self.client, self.headers, work)
        verify_work.assert_not_awaited()

