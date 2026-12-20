"""Rebuild the exact permit-backed funding context for Node authorization."""
from __future__ import annotations
from datetime import datetime, timezone
from typing import Any, Callable, Protocol
from core.schemas.create_intent_request import CreateIntentRequest
from transactions.native.funding.prepare_funding_deposit_accounts import prepare_funding_deposit_accounts
from verification.work.assert_funding_permit_terms import assert_funding_permit_terms


class Dependencies(Protocol):
    TCAP_PROGRAM_ID: str
    _verify_payment_authorization_from_signed_message: Callable[..., Any]
    funding_nullifier: Callable[..., Any]
    resolve_tcap_registered_asset: Callable[..., Any]
    ui_amount_to_base_units: Callable[..., Any]
    validate_funding_note: Callable[..., Any]


async def _settlement_funding_context(
    node: Dependencies, funding: dict[str, Any],
) -> tuple[CreateIntentRequest, dict[str, Any], dict[str, Any]]:
    if funding.get("kind") != "AUTHORIZED_FUNDING":
        raise ValueError("Atomic funding work is not awaiting its credit authorization")
    request = CreateIntentRequest(**(funding.get("payload") or {}))
    commitment = str(funding.get("payloadCommitment") or "")
    if not commitment:
        raise ValueError("Funding authorization commitment is missing")
    verified = await node._verify_payment_authorization_from_signed_message(
        request, work_id=str(funding["id"]), authorization_payload_commitment=commitment,
    )
    asset = await node.resolve_tcap_registered_asset(request.tokenMintAddress)
    if str(verified.get("tokenDecimals")) != str(asset["decimals"]):
        raise ValueError("Signed token decimals differ from the current TCAP asset")
    amount = node.ui_amount_to_base_units(request.amount, int(asset["decimals"]))
    accounts = await prepare_funding_deposit_accounts(
        node, request, verified, amount,
        source_address=request.senderFundingDepositPermit.terms.source,
    )
    note = node.validate_funding_note(request.fundingNote)
    authorization_expiry = datetime.fromisoformat(verified["senderAuthorizationExpiresAt"].replace("Z", "+00:00"))
    from transactions.native.funding.verify_native_deposit_permit import verify_native_deposit_permit
    verify_native_deposit_permit(node.TCAP_PROGRAM_ID, request.senderFundingDepositPermit)
    if request.senderFundingDepositPermit.terms.expiresAt <= int(datetime.now(timezone.utc).timestamp()):
        raise ValueError("Deposit permit has expired")
    if accounts["assetEntry"] != asset["assetEntry"] or accounts["tokenProgram"] != asset["tokenProgram"]:
        raise ValueError("Deposit permit asset differs from the current TCAP registration")
    context = {
        "depositAccounts": accounts,
        "depositAmountBaseUnits": str(amount),
        "fundingNoteCommitment": note["commitment"],
        "tokenId": asset["tokenId"],
        "nullifier": node.funding_nullifier(note),
        "atomicDeposit": True,
    }
    return request, asset, context
