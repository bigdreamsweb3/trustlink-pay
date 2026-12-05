"""Keep Prover transport failures retryable in Receiver work dispatch."""
import os
from unittest.mock import patch

from fastapi import HTTPException
from settlement.proving.remote.contract import RemoteProverUnavailable
from verification.work.verify_receiver_work import _verify_receiver_work


async def test_remote_outage_remains_retryable(self) -> None:
    with patch.dict(os.environ, self.settings), patch(
        self.adapter, side_effect=RemoteProverUnavailable("GPRU_REMOTE_TRANSPORT_FAILED"),
    ):
        with self.assertRaises(HTTPException) as result:
            await _verify_receiver_work(self.node, self.work)
    self.assertEqual(result.exception.status_code, 503)
    self.assertEqual(result.exception.detail, "GPRU_REMOTE_TRANSPORT_FAILED")
    self.node._verify_private_coordination_work.assert_not_awaited()
