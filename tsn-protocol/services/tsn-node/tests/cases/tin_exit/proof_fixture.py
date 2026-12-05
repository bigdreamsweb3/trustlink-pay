"""Create synthetic verifier account and subprocess response bytes for the Python adapter."""
import hashlib

from settlement.exit.proof_contract import CIRCUIT, PRIMITIVES


SETTINGS = {
    "GPRU_TIN_EXIT_VERIFICATION_KEY_PATH": "exit-verification-key.json",
    "GPRU_TIN_EXIT_PROVER_METADATA_PATH": "exit-metadata.json",
    "GPRU_TIN_EXIT_PROVER_METADATA_SHA256": "ab" * 32,
}


def proof_fixture() -> tuple[dict, dict, dict]:
    signals = [format(value, "064x") for value in range(1, 22)]
    proof = {"publicInputs": signals, "proofA": "01" * 64, "proofB": "02" * 128, "proofC": "03" * 64}
    # These bytes exercise account and IPC binding without an enrolled exit proving key.
    key = bytes(range(1, 233)) * 8
    circuit = hashlib.sha256(
        b"TSN_GPRU_HIDDEN_HEAD_TIN_EXIT_V1\0" + (CIRCUIT / "main.circom").read_bytes()
        + PRIMITIVES.read_bytes(),
    ).digest()
    key_commitment = hashlib.sha256(b"GPRU_TIN_EXIT_VERIFYING_KEY_V1\0" + key).digest()
    discriminator = hashlib.sha256(b"account:GpruTinExitVerifierV1").digest()[:8]
    verifier = discriminator + b"\x01\x00" + b"\x11" * 32 + circuit + key_commitment + b"\xfc\x01" + key
    result = {**proof, "circuitCommitment": circuit.hex(), "verifyingKeyCommitment": key_commitment.hex(),
              "verifierBytes": key.hex()}
    return proof, {"expected_public_inputs": tuple(signals), "verifier_data": verifier, "verifier_bump": 252}, result
