"""Keep the established Node preparation path as the default."""
import os
from unittest.mock import patch

from verification.work.verify_receiver_work import _verify_receiver_work


async def test_existing_node_preparer_remains_default(self) -> None:
    with patch.dict(os.environ, {"TSN_GPRU_REMOTE_PROVER_URL": ""}):
        self.assertEqual(await _verify_receiver_work(self.node, self.work), {"selected": "local"})
    self.node._receiver_work_by_id.assert_not_awaited()
