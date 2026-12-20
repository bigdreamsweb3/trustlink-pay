"""Validate a finalized permit redemption made by an independent sponsor."""
from typing import Any, Callable, Protocol
from core.schemas.tcap_deposit_permit import TcapDepositPermitTerms
from .native_permit_instructions import NATIVE_PERMIT_SELECTOR, native_permit_instructions
from .verify_native_deposit_permit import VerifiedNativeDepositPermit


class Dependencies(Protocol):
    decode_base58: Callable[..., Any]


def assert_reconciled_permit_transaction(
    node: Dependencies, tx: dict[str, Any], signature: str, program: str,
    terms: TcapDepositPermitTerms, verified: VerifiedNativeDepositPermit,
) -> None:
    """Match one top-level permit invocation in a finalized legacy or v0 transaction."""
    version = tx.get("version", "legacy")
    if version != "legacy" and (type(version) is not int or version != 0):
        raise ValueError("Reconciled funding transaction version is invalid")
    try:
        transaction = tx["transaction"]
        message = transaction["message"]
        static_keys = message["accountKeys"]
        required = message["header"]["numRequiredSignatures"]
        signatures = transaction["signatures"]
        loaded = tx["meta"].get("loadedAddresses") or {}
        writable, readonly = loaded.get("writable", []), loaded.get("readonly", [])
        if (type(required) is not int or not isinstance(static_keys, list) or not 0 < required <= len(static_keys)
            or not isinstance(signatures, list) or len(signatures) != required or signatures[0] != signature
            or not isinstance(writable, list) or not isinstance(readonly, list)
            or not isinstance(message["instructions"], list)
            or len(node.decode_base58(signature)) != 64):
            raise ValueError("Reconciled funding transaction header is invalid")
        keys = [*static_keys, *writable, *readonly]
        instructions = []
        for instruction in message["instructions"]:
            indexes = instruction["accounts"]
            program_index = instruction["programIdIndex"]
            if (not isinstance(indexes, list)
                or any(type(index) is not int or not 0 <= index < len(keys) for index in [program_index, *indexes])
                or not isinstance(instruction["data"], str)):
                raise ValueError("Reconciled funding transaction instructions are invalid")
            instructions.append((keys[program_index], [keys[index] for index in indexes], node.decode_base58(instruction["data"])))
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError("Reconciled funding transaction encoding is invalid") from exc

    matches = 0
    for index, (program_id, accounts, data) in enumerate(instructions):
        if (index > 0 and program_id == program and accounts and accounts[0] in static_keys[:required]
            and data[:8] == NATIVE_PERMIT_SELECTOR
            and instructions[index - 1:index + 1] == native_permit_instructions(program, terms, verified, accounts[0])):
            matches += 1
    if matches != 1:
        raise ValueError("Reconciled transaction differs from the exact native TCAP deposit permit")
