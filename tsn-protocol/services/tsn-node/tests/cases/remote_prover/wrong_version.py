"""Prevent proving with a preparation from a different work state."""
from settlement.proving.remote.contract import RemoteProverError
from settlement.proving.remote.run_prover import run_prover


async def test_wrong_version(self) -> None:
    self.view["workStateVersion"] -= 1
    with self.assertRaisesRegex(RemoteProverError, "PREPARATION_BINDING"):
        await run_prover(self.remote, self.request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertFalse(self.jobs)
