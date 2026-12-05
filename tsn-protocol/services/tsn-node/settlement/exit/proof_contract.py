"""Constants from the hidden-head exit proof and GpruTinExitVerifierV1 account ABI."""
import hashlib
from pathlib import Path

from security.cryptography.gpru_contract import BABYJUB_FIELD as FIELD


CIRCUITS = Path(__file__).resolve().parents[4] / "programs/gpru/circuits"
CIRCUIT = CIRCUITS / "hidden_head_tin_exit_v1"
PRIMITIVES = CIRCUITS / "hidden_head_tin_debit_v1/primitives.circom"
PUBLIC_INPUTS = 21
PROOF_FIELDS = ("publicInputs", "proofA", "proofB", "proofC")
PROOF_WIDTHS = (("proofA", 128), ("proofB", 256), ("proofC", 128))
VERIFIER_DISCRIMINATOR = hashlib.sha256(b"account:GpruTinExitVerifierV1").digest()[:8]
VERIFIER_KEY_OFFSET = 108
VERIFIER_SIZE = VERIFIER_KEY_OFFSET + 64 + 3 * 128 + (PUBLIC_INPUTS + 1) * 64
