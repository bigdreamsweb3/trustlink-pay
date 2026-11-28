"""approval_message: private preparation component; validates the canonical debit contract.

Inputs, outputs and failure predicates are defined by the typed implementation.
Dependencies are explicit imports; no service state or RPC is accessed.
"""
from __future__ import annotations
from .contract import CANONICAL_DOMAIN_DISPLAY
from .scalar import scalar


def approval_message(authorization_commitment: int) -> bytes:
    commitment = scalar(authorization_commitment, nonzero=True).to_bytes(32, "big").hex()
    return "\n".join([
        "TSN TIN Balance Payment Approval", "---",
        "Purpose: Approve the amount and recipient bound to this payment commitment",
        f"Payment Commitment: {commitment}", f"Domain: {CANONICAL_DOMAIN_DISPLAY}",
    ]).encode("ascii")
