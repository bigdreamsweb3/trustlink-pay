"""Verify the signed payment and detached permit, then prepare its atomic private credit."""
from __future__ import annotations
from datetime import datetime
from typing import Any, Callable, Protocol
from core.schemas.create_intent_request import CreateIntentRequest
from transactions.native.funding.prepare_funding_deposit_accounts import prepare_funding_deposit_accounts
from .assert_funding_permit_terms import assert_funding_permit_terms


class Dependencies(Protocol):
    TCAP_PROGRAM_ID: str
    _verify_payment_authorization_from_signed_message: Callable[..., Any]
    _construct_verified_tcap_transition: Callable[..., Any]
    funding_nullifier: Callable[..., Any]
    resolve_tcap_registered_asset: Callable[..., Any]
    ui_amount_to_base_units: Callable[..., Any]
    validate_funding_note: Callable[..., Any]


async def prepare_receiver_funding(node: Dependencies, work: dict[str, Any]) -> dict[str, Any]:
    request = CreateIntentRequest(**work["payload"])
    commitment = str(work.get("payloadCommitment") or "")
    if not commitment:
        raise ValueError("Funding authorization commitment is missing or changed")
    verified = await node._verify_payment_authorization_from_signed_message(
        request, work_id=str(work["id"]), authorization_payload_commitment=commitment,
    )
    amount = node.ui_amount_to_base_units(request.amount, int(verified["tokenDecimals"]))
    if amount <= 0 or str(request.senderFundingDepositPermit.terms.amountBaseUnits) != str(amount):
        raise ValueError("Deposit permit amount differs from the signed payment")
    accounts = await prepare_funding_deposit_accounts(
        node, request, verified, amount, source_address=request.senderFundingDepositPermit.terms.source,
    )
    note = node.validate_funding_note(request.fundingNote)
    signed_expiry = datetime.fromisoformat(verified["senderAuthorizationExpiresAt"].replace("Z", "+00:00"))
    assert_funding_permit_terms(
        node.TCAP_PROGRAM_ID, request.senderFundingDepositPermit, accounts, amount,
        note["commitment"], signed_expiry,
    )
    asset = await node.resolve_tcap_registered_asset(request.tokenMintAddress)
    context = {
        "depositAccounts": accounts,
        "depositAmountBaseUnits": str(amount),
        "fundingNoteCommitment": note["commitment"],
        "tokenId": asset["tokenId"],
        "nullifier": node.funding_nullifier(note),
        "atomicDeposit": True,
    }
    transition = await node._construct_verified_tcap_transition(work, funding_context=(request, asset, context))
    return {
        "verifiedPayload": {
            "senderFundingMode": request.senderFundingMode,
            "senderFundingDepositPermit": request.senderFundingDepositPermit.model_dump(),
            "tcapCreditTransition": transition,
        },
        "verificationType": "TSN_TCAP_GPRU_HIDDEN_HEAD_V1",
    }
