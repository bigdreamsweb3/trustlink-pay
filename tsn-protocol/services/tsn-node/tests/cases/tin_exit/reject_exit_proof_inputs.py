"""Reject substitutions in the proof statement and enrolled account before subprocess execution."""
import os
from unittest.mock import patch

from settlement.exit.verify_proof import verify_tin_exit_proof_v1

from .proof_fixture import SETTINGS, proof_fixture


async def test_reject_exit_proof_inputs(self):
    proof, parameters, _ = proof_fixture()
    inputs = proof["publicInputs"]
    verifier = parameters["verifier_data"]
    with patch.dict(os.environ, SETTINGS, clear=True), patch(
        "settlement.exit.verify_proof.asyncio.create_subprocess_exec",
    ) as start:
        for index in range(21):
            changed = inputs.copy()
            changed[index] = "00" * 32
            with self.subTest(index=index), self.assertRaisesRegex(ValueError, "PUBLIC_STATEMENT_MISMATCH"):
                await verify_tin_exit_proof_v1({**proof, "publicInputs": changed}, **parameters)
        for changed in (
            verifier[:-1], b"\x00" + verifier[1:], verifier[:8] + b"\x02" + verifier[9:],
            verifier[:106] + b"\xff" + verifier[107:], verifier[:107] + b"\x00" + verifier[108:],
        ):
            with self.assertRaisesRegex(ValueError, "VERIFIER_UNAVAILABLE"):
                await verify_tin_exit_proof_v1(proof, **{**parameters, "verifier_data": changed})
        for index in (42, 74, 108):
            changed = verifier[:index] + bytes([verifier[index] ^ 1]) + verifier[index + 1:]
            with self.subTest(verifier_offset=index), self.assertRaisesRegex(ValueError, "VERIFIER_BINDING_MISMATCH"):
                await verify_tin_exit_proof_v1(proof, **{**parameters, "verifier_data": changed})
        with self.assertRaisesRegex(ValueError, "PROOF_ENCODING_INVALID"):
            await verify_tin_exit_proof_v1({**proof, "proofB": "00"}, **parameters)
        start.assert_not_awaited()
