"""A permanent job error cannot consume more attempts or publish."""
from settlement.proving.remote.contract import RemoteProverError
from settlement.proving.remote.run_prover import run_prover


async def test_failed(self) -> None:
    self.failures[1] = ("INVALID_PRIVATE_INPUT", False)
    with self.assertRaisesRegex(RemoteProverError, "JOB_FAILED"):
        await run_prover(self.remote, self.request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertEqual(len(self.jobs), 1)
    self.assertNotIn(("verified", "proof"), self.events)
