"""Refuse an expired work generation on the opt-in Prover path."""
import os
from functools import partial
from unittest.mock import patch

from fastapi import HTTPException
from verification.work.verify_receiver_work import _verify_receiver_work

from .attempt_proving import attempt_proving


async def test_opt_in_rejects_stale_work_without_falling_back(self) -> None:
    stale = {**self.work, "stateVersion": 3}
    self.node._receiver_work_by_id.side_effect = [self.work, stale]
    with patch.dict(os.environ, self.settings), patch(self.adapter, side_effect=partial(attempt_proving, self)):
        with self.assertRaises(HTTPException) as result:
            await _verify_receiver_work(self.node, self.work)
    self.assertEqual(result.exception.status_code, 503)
    self.assertEqual(result.exception.detail, "GPRU_REMOTE_WORK_LEASE_CHANGED")
    self.node._verify_private_coordination_work.assert_not_awaited()
