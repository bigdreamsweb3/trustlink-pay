"""Reject failed verification and responses with different proof or verifier material."""
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from settlement.exit.verify_proof import verify_tin_exit_proof_v1

from .proof_fixture import SETTINGS, proof_fixture


async def test_reject_exit_verifier_response(self):
    proof, parameters, result = proof_fixture()
    for field, changed in (
        ("publicInputs", list(reversed(proof["publicInputs"]))), ("proofC", "ff" * 64),
        ("circuitCommitment", "ff" * 32), ("verifyingKeyCommitment", "ff" * 32),
        ("verifierBytes", "00" + result["verifierBytes"][2:]),
    ):
        stdout = json.dumps({**result, field: changed}).encode("ascii")
        process = SimpleNamespace(communicate=AsyncMock(return_value=(stdout, None)), returncode=0)
        with self.subTest(field=field), patch.dict(os.environ, SETTINGS, clear=True), patch(
            "settlement.exit.verify_proof.asyncio.create_subprocess_exec", return_value=process,
        ), self.assertRaisesRegex(ValueError, "PROOF_BINDING_MISMATCH"):
            await verify_tin_exit_proof_v1(proof, **parameters)

    for returncode, stdout in ((1, b""), (0, b"invalid JSON")):
        process = SimpleNamespace(communicate=AsyncMock(return_value=(stdout, None)), returncode=returncode)
        with patch.dict(os.environ, SETTINGS, clear=True), patch(
            "settlement.exit.verify_proof.asyncio.create_subprocess_exec", return_value=process,
        ), self.assertRaisesRegex(ValueError, "LOCAL_PROOF_FAILED"):
            await verify_tin_exit_proof_v1(proof, **parameters)

    with patch.dict(os.environ, clear=True), self.assertRaisesRegex(RuntimeError, "VERIFIER_NOT_CONFIGURED"):
        await verify_tin_exit_proof_v1(proof, **parameters)
