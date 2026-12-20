"""Verify the exact finalized permit transaction and its funded leaf."""
from __future__ import annotations

from typing import Any, Callable, Protocol
from core.schemas.tcap_deposit_permit import TcapDepositPermit
from settlement.funding.decode_append_events import decode_append_events
from settlement.funding.funded_leaf import funded_leaf
from .assert_permit_deposit_transaction import assert_permit_deposit_transaction
from .assert_reconciled_permit_transaction import assert_reconciled_permit_transaction
from .verify_native_deposit_permit import verify_native_deposit_permit


class Dependencies(Protocol):
    TCAP_PROGRAM_ID: str
    _read_solana_shortvec: Callable[..., Any]
    decode_base58: Callable[..., Any]
    solana_rpc: Callable[..., Any]


async def verify_finalized_tcap_deposit_permit(
    node: Dependencies, *, permit: TcapDepositPermit, result: dict[str, Any],
    transition: dict[str, Any], wallet: str, token_mint: str,
) -> dict[str, Any]:
    """Return a funding receipt only from a successful matching finalized redemption."""
    terms = permit.terms
    program = node.TCAP_PROGRAM_ID
    verified = verify_native_deposit_permit(program, permit)
    signature = result.get("signature")
    stage = result.get("stage")
    if (not isinstance(signature, str) or not 86 <= len(signature) <= 88
        or stage not in ("TCAP_FUND_WITH_PERMIT_V1_CONFIRMED", "TCAP_FUND_WITH_PERMIT_V1_RECONCILED")
        or result.get("permitDigest") != verified.digest.hex()
        or terms.owner != wallet or terms.mint != token_mint
        or terms.amountBaseUnits != transition["depositAmountBaseUnits"]
        or terms.fundingNoteCommitment != transition["fundingNoteCommitment"]):
        raise ValueError("Sponsored funding result does not bind the original permit")
    reconciled = stage == "TCAP_FUND_WITH_PERMIT_V1_RECONCILED"
    reply = await node.solana_rpc("getTransaction", [
        signature, {"encoding": "json" if reconciled else "base64", "commitment": "finalized", "maxSupportedTransactionVersion": 0},
    ])
    tx = reply.get("result")
    if not isinstance(tx, dict) or not isinstance(tx.get("meta"), dict) or "err" not in tx["meta"] or tx["meta"]["err"] is not None:
        raise ValueError("Sponsored funding transaction is not finalized successfully")
    slot = tx.get("slot")
    if type(slot) is not int or not 0 < slot < 1 << 64:
        raise ValueError("Finalized sponsored funding transaction slot is invalid")
    if reconciled:
        if result.get("redeemedSlot") != slot:
            raise ValueError("Reconciled funding result differs from the finalized redemption")
        assert_reconciled_permit_transaction(node, tx, signature, program, terms, verified)
    else:
        wire = tx.get("transaction")
        if not isinstance(wire, list) or len(wire) != 2 or not isinstance(wire[0], str) or wire[1] != "base64":
            raise ValueError("Finalized sponsored funding transaction encoding is invalid")
        assert_permit_deposit_transaction(node, wire[0], result, program, permit, verified)

    events = decode_append_events(tx, terms.fundingRoot, program, ignore_other_roots=reconciled)
    amount = int(terms.amountBaseUnits)
    leaf = funded_leaf(terms.fundingNoteCommitment, transition["tokenId"], amount)
    if sum(event["leaf"] == leaf for event in events) != 1 or (not reconciled and len(events) != 1):
        raise ValueError("Finalized permit deposit has no matching funded-note append")
    return {"signature": signature, "slot": slot, "amountBaseUnits": str(amount), "mint": token_mint}
