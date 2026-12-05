"""Verify an exit proof against the exact statement and enrolled verifier."""
import asyncio
import hashlib
import json
import os
import re
from collections.abc import Sequence

from settlement.proving.prover_node_args import prover_node_args
from settlement.proving.resource_limits import LOCAL_PROVER_LOCK

from .proof_contract import CIRCUIT, FIELD, PRIMITIVES, PROOF_FIELDS, PROOF_WIDTHS, PUBLIC_INPUTS
from .proof_contract import VERIFIER_DISCRIMINATOR, VERIFIER_KEY_OFFSET, VERIFIER_SIZE


async def verify_tin_exit_proof_v1(
    proof: dict, *, expected_public_inputs: Sequence[str], verifier_data: bytes, verifier_bump: int,
) -> dict:
    """Verify only public proof data against the caller's authenticated GPRU PDA and statement."""
    if not isinstance(expected_public_inputs, Sequence):
        raise ValueError("GPRU_TIN_EXIT_PUBLIC_STATEMENT_MISMATCH")
    expected = list(expected_public_inputs)
    if (len(expected) != PUBLIC_INPUTS
            or any(not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value)
                   or int(value, 16) >= FIELD for value in expected)
            or not isinstance(proof, dict) or set(proof) != set(PROOF_FIELDS)
            or proof["publicInputs"] != expected):
        raise ValueError("GPRU_TIN_EXIT_PUBLIC_STATEMENT_MISMATCH")
    if any(not isinstance(proof[name], str) or len(proof[name]) != width
           or not re.fullmatch(r"[0-9a-f]+", proof[name]) for name, width in PROOF_WIDTHS):
        raise ValueError("GPRU_TIN_EXIT_PROOF_ENCODING_INVALID")
    if (not isinstance(verifier_data, bytes) or len(verifier_data) != VERIFIER_SIZE
            or verifier_data[:8] != VERIFIER_DISCRIMINATOR or verifier_data[8:10] != b"\x01\x00"
            or type(verifier_bump) is not int or verifier_data[106] != verifier_bump
            or verifier_data[107] != 1):
        raise ValueError("GPRU_TIN_EXIT_VERIFIER_UNAVAILABLE")

    circuit = hashlib.sha256(
        b"TSN_GPRU_HIDDEN_HEAD_TIN_EXIT_V1\0" + (CIRCUIT / "main.circom").read_bytes()
        + PRIMITIVES.read_bytes(),
    ).digest()
    key = verifier_data[VERIFIER_KEY_OFFSET:]
    key_commitment = hashlib.sha256(b"GPRU_TIN_EXIT_VERIFYING_KEY_V1\0" + key).digest()
    if verifier_data[42:74] != circuit or verifier_data[74:106] != key_commitment:
        raise ValueError("GPRU_TIN_EXIT_VERIFIER_BINDING_MISMATCH")
    required = (
        "GPRU_TIN_EXIT_VERIFICATION_KEY_PATH", "GPRU_TIN_EXIT_PROVER_METADATA_PATH",
        "GPRU_TIN_EXIT_PROVER_METADATA_SHA256",
    )
    if any(not os.environ.get(name) for name in required):
        raise RuntimeError("GPRU_TIN_EXIT_VERIFIER_NOT_CONFIGURED")

    # Copy by field before awaiting so the expected statement and exact proof stay fixed.
    checked = {name: proof[name] for name in PROOF_FIELDS}
    checked["publicInputs"] = expected
    payload = json.dumps(checked, separators=(",", ":")).encode("ascii")
    async with LOCAL_PROVER_LOCK:
        process = await asyncio.create_subprocess_exec(
            *prover_node_args(), str(CIRCUIT / "tools/node-prove.mjs"), "--verify",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(payload), 300)
        except BaseException:
            if process.returncode is None:
                process.kill()
            await process.wait()
            raise
    if process.returncode or len(stdout) > 16_000:
        raise ValueError("GPRU_TIN_EXIT_LOCAL_PROOF_FAILED")
    try:
        result = json.loads(stdout)
    except (ValueError, UnicodeError):
        raise ValueError("GPRU_TIN_EXIT_LOCAL_PROOF_FAILED") from None
    if result != {**checked, "circuitCommitment": circuit.hex(), "verifyingKeyCommitment": key_commitment.hex(),
                  "verifierBytes": key.hex()}:
        raise ValueError("GPRU_TIN_EXIT_PROOF_BINDING_MISMATCH")
    return checked
