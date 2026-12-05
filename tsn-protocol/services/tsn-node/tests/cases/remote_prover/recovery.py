"""Exercise response loss, proof failure, restart and idempotent replay."""
from dataclasses import replace

from settlement.proving.remote.run_prover import run_prover


async def test_recovery(self) -> None:
    self.lose_preparation_response = True
    self.failures[1] = ("INTERRUPTED", True)
    self.failures[2] = ("EXPIRED", True)
    result = await run_prover(self.remote, self.request, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertEqual(result, self.view["transition"])
    self.assertEqual(len(self.prepared_bodies), 2)
    self.assertEqual(*self.prepared_bodies)
    self.assertEqual([job["attempt"] for job in self.jobs], [1, 2, 3])
    self.assertTrue(all(job["publicInputs"] == self.inputs for job in self.jobs))
    restored = replace(self.request, deadline=self.request.deadline + 5, facts={"mock": "fresh observations"})
    await run_prover(self.remote, restored, self.verify_statement, self.verify_proof, self.recheck_work)
    self.assertEqual(len(self.prepared_bodies), 2)
    self.assertEqual(len(self.jobs), 3)
    self.assertEqual(self.events.count(("verified", "proof")), 2)
