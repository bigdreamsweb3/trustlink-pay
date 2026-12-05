"""A received and independently checked proof cannot publish after the work lease expires."""
from settlement.proving.remote.contract import RemoteProverUnavailable
from settlement.proving.remote.run_prover import run_prover


async def test_lost_lease(self) -> None:
    self.lose_after_verification = True
    with self.assertRaisesRegex(RemoteProverUnavailable, "lease expired"):
        await run_prover(self.remote, self.request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertIn(("verified", "proof"), self.events)
    self.assertNotIn(("POST", f"/v1/preparations/{self.request.job_id}/publish"), self.events)
