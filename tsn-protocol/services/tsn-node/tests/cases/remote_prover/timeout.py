"""Surface endpoint outage as a bounded, retryable timeout."""
from dataclasses import replace
import time

from settlement.proving.remote.contract import RemoteProverUnavailable
from settlement.proving.remote.run_prover import run_prover


async def test_timeout(self) -> None:
    self.transport_down = True
    request = replace(self.request, deadline=int(time.time()) + 1)
    with self.assertRaisesRegex(RemoteProverUnavailable, "TIMEOUT"):
        await run_prover(self.remote, request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertNotIn(("approved", "statement"), self.events)
