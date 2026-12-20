"""Check exact permit redemption instructions and their finalized transaction identity."""
from __future__ import annotations

import base64
import hashlib
import re
from typing import Any, Callable, Protocol
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from app.solana_pubkey import Pubkey
from core.schemas.tcap_deposit_permit import TcapDepositPermit
from .parse_signed_tcap_deposit_message import _parse_signed_tcap_deposit_message
from .parse_signed_tcap_deposit_instructions import _parse_signed_tcap_deposit_instructions
from .verify_native_deposit_permit import VerifiedNativeDepositPermit
from .native_permit_instructions import native_permit_instructions


class Dependencies(Protocol):
    _read_solana_shortvec: Callable[..., Any]
    decode_base58: Callable[..., Any]


def assert_permit_deposit_transaction(
    node: Dependencies, wire_b64: str, result: dict[str, Any], program_id: str,
    permit: TcapDepositPermit, verified: VerifiedNativeDepositPermit,
) -> None:
    """Check the canonical sponsored legacy wire and exact durable checkpoint."""
    wire = base64.b64decode(wire_b64, validate=True)
    signature_count, signature_offset = node._read_solana_shortvec(wire, 0)
    signature = node.decode_base58(result["signature"])
    if signature_count != 1 or signature_offset != 1 or len(signature) != 64 or wire[1:65] != signature:
        raise ValueError("Finalized permit transaction signature differs from the funding result")
    message, _, accounts, blockhash = _parse_signed_tcap_deposit_message(node, wire_b64)
    height = result.get("lastValidBlockHeight")
    if isinstance(height, str) and re.fullmatch(r"[1-9][0-9]{0,15}", height):
        height = int(height)
    if (
        result.get("blockhash") != blockhash or result.get("wireBytes") != len(wire)
        or result.get("wireSha256") != hashlib.sha256(wire).hexdigest()
        or type(height) is not int or not 0 < height <= 9_007_199_254_740_991
    ):
        raise ValueError("Finalized permit transaction differs from the signed checkpoint")
    payer = accounts[0]
    try:
        VerifyKey(bytes(Pubkey.from_string(payer))).verify(message, signature)
    except BadSignatureError as exc:
        raise ValueError("Finalized permit transaction payer signature is invalid") from exc

    expected = native_permit_instructions(program_id, permit.terms, verified, payer)
    if _parse_signed_tcap_deposit_instructions(node, wire_b64) != expected:
        raise ValueError("Finalized transaction differs from the exact native TCAP deposit permit")
