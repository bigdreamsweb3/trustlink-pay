"""Record independent verifier invocation and validate its exact inputs."""


async def verify_proof(self, proof: dict, transition: dict, inputs: list[str]) -> dict:
    self.events.append(("verified", "proof"))
    self.assertEqual(inputs, self.inputs)
    self.assertEqual(proof, self.proof)
    return transition
