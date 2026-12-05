"""Verify Ed25519 consent against current trusted TIN exit context."""
import hashlib
import re

from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from .build_approval_message import build_tin_exit_approval_message_v1
from .contract import MAX_APPROVAL_SECONDS, TinExitApprovalV1, TinExitContextV1


def verify_tin_exit_approval_v1(
    approval: TinExitApprovalV1,
    signature: dict[str, str],
    *,
    expected: TinExitContextV1,
    expected_owner_commitment: str,
    now_seconds: int,
    current_slot: int,
) -> None:
    """Reconstruct the exact message and raise ValueError on a mismatch or expiry.

    The caller supplies independently authenticated asset, lineage and owner values.
    This check authenticates consent only. Opening authentication and replay
    enforcement belong to the exit execution path.
    """
    message = build_tin_exit_approval_message_v1(approval)
    if any(approval[name] != expected[name] for name in TinExitContextV1.__required_keys__):
        raise ValueError("Exit approval differs from the authenticated sender or deployment context")
    if type(now_seconds) is not int or not 0 < int(approval["expiresAt"]) - now_seconds <= MAX_APPROVAL_SECONDS:
        raise ValueError("Exit approval expiry is outside its validity interval")
    if type(current_slot) is not int or not int(approval["validAfterSlot"]) <= current_slot <= int(approval["expiresAtSlot"]):
        raise ValueError("Exit approval is outside its slot interval")
    if not isinstance(signature, dict) or set(signature) != {"ownerPublicKey", "signature"}:
        raise ValueError("Exit approval signature has an unsupported field set")
    owner, signed = signature["ownerPublicKey"], signature["signature"]
    if (not isinstance(owner, str) or not re.fullmatch(r"[0-9a-f]{64}", owner)
            or not isinstance(signed, str) or not re.fullmatch(r"[0-9a-f]{128}", signed)):
        raise ValueError("Exit approval has a malformed owner or signature")
    owner_bytes = bytes.fromhex(owner)
    if hashlib.sha256(owner_bytes).hexdigest() != expected_owner_commitment:
        raise ValueError("Exit approval is not from the registered sender owner")
    try:
        VerifyKey(owner_bytes).verify(message, bytes.fromhex(signed))
    except BadSignatureError as exc:
        raise ValueError("Exit approval signature does not bind this request") from exc
