"""Check that the Node exit adapter sends only the proof to verify-only mode."""
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from settlement.exit.verify_proof import verify_tin_exit_proof_v1

from .proof_fixture import SETTINGS, proof_fixture


async def test_verify_exit_proof(self):
    proof, parameters, result = proof_fixture()
    process = SimpleNamespace(communicate=AsyncMock(return_value=(json.dumps(result).encode("ascii"), None)), returncode=0)
    with patch.dict(os.environ, SETTINGS, clear=True), patch(
        "settlement.exit.verify_proof.asyncio.create_subprocess_exec", return_value=process,
    ) as start:
        checked = await verify_tin_exit_proof_v1(proof, **parameters)
    self.assertEqual(checked, proof)
    self.assertEqual(start.await_args.args[-1], "--verify")
    self.assertTrue(start.await_args.args[-2].endswith("node-prove.mjs"))
    self.assertEqual(json.loads(process.communicate.await_args.args[0]), proof)
