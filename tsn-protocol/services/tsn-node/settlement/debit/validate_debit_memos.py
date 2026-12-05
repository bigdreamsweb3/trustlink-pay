"""Validate both canonical owner Memos against ordered public debit inputs."""
import base64
import hashlib

from .contract import FIELD


def validate_debit_memos(memos: list[str], inputs: list[str]) -> list[bytes]:
    if not isinstance(memos, list) or len(memos) != 2:
        raise ValueError("TIN_DEBIT_MEMOS_INVALID")
    encoded = []
    for leg, memo in enumerate(memos):
        prefix = "TSN_GPRU_TIN_DEBIT_MEMO_V1:"
        if not isinstance(memo, str) or len(memo) != 582 or not memo.startswith(prefix):
            raise ValueError("TIN_DEBIT_MEMO_INVALID")
        binary = base64.urlsafe_b64decode(memo[len(prefix):] + "=")
        if len(binary) != 416 or binary[:2] != bytes([1, leg]) or base64.urlsafe_b64encode(binary).decode().rstrip("=") != memo[len(prefix):]:
            raise ValueError("TIN_DEBIT_MEMO_INVALID")
        fields = ((2, 14 + leg), (34, 16 + leg), (66, 18 + leg), (98, 10), (130, 20 + leg), (162, 22 + leg), (194, 24 + leg))
        if any(binary[offset:offset + 32].hex() != inputs[index] for offset, index in fields) or format(int.from_bytes(hashlib.sha256(memo.encode()).digest(), "big") % FIELD, "064x") != inputs[12 + leg]:
            raise ValueError("TIN_DEBIT_MEMO_STATEMENT_MISMATCH")
        encoded.append(memo.encode("ascii"))
    return encoded
