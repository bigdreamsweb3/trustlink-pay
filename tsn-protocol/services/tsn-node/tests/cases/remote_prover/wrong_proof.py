"""Reject a returned proof for different public inputs before verification or publication."""
from settlement.proving.remote.contract import RemoteProverError
from settlement.proving.remote.run_prover import run_prover


async def test_wrong_proof(self) -> None:
    self.proof["publicInputs"] = self.inputs[::-1]
    with self.assertRaisesRegex(RemoteProverError, "PROOF_BINDING"):
        await run_prover(self.remote, self.request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertNotIn(("verified", "proof"), self.events)
    self.assertNotIn(("POST", f"/v1/preparations/{self.request.job_id}/publish"), self.events)
