"""_verify_receiver_work: extracted async component.

Inputs and outputs retain the annotations and validation below. Dependencies are
explicit structural ports; raised errors retain the original contract.
"""
from __future__ import annotations
from typing import Any
import hashlib
import os
from core.schemas.create_intent_request import CreateIntentRequest
from transactions.native.funding.funding_blockhash_context import _funding_blockhash_context
from .prepare_receiver_funding import prepare_receiver_funding
from typing import Any, Callable, Protocol

class Dependencies(Protocol):
    TCAP_PROGRAM_ID: Any
    _node_verification_message: Callable[..., Any]
    _node_verification_signing_key: Callable[..., Any]
    _stable_verification_json: Callable[..., Any]
    _parse_canonical_expiry: Callable[..., Any]
    solana_rpc: Callable[..., Any]
    _construct_verified_tcap_transition: Callable[..., Any]
    _normalize_tin_operation_input: Callable[..., Any]
    _parse_signed_tcap_deposit_instructions: Callable[..., Any]
    _receiver_work_by_id: Callable[..., Any]
    _select_tcap_private_funding_deposit: Callable[..., Any]
    _simulate_owner_signed_tcap_deposit: Callable[..., Any]
    _read_solana_shortvec: Callable[..., Any]
    _verify_payment_authorization_from_signed_message: Callable[..., Any]
    _verify_private_coordination_work: Callable[..., Any]
    assert_tin_operation_can_enter: Callable[..., Any]
    funding_root_address: Callable[..., Any]
    ui_amount_to_base_units: Callable[..., Any]


async def _verify_receiver_work(node: Dependencies, work: dict[str, Any]) -> dict[str, Any]:
    kind = str(work.get("kind") or "")
    payload = work.get("payload")
    if not isinstance(payload, dict):
        raise ValueError("Receiver work payload must be an object")
    remote_url = os.environ.get("TSN_GPRU_REMOTE_PROVER_URL")
    if kind == "TIN_DEBIT":
        if remote_url:
            from .verify_remote_prover_work import verify_remote_prover_work
            return await verify_remote_prover_work(node, remote_url, work)
        from settlement.debit.prepare_work import prepare_debit_work
        return await prepare_debit_work(node, work)
    if kind == "AUTHORIZED_FUNDING":
        if work.get("fundingPhase") != "SIGNED_PERMIT" or not isinstance(payload.get("senderFundingDepositPermit"), dict):
            raise ValueError("Funding work must include its detached deposit permit at ingress")
        if remote_url:
            from .verify_remote_prover_work import verify_remote_prover_work
            return await verify_remote_prover_work(node, remote_url, work)
        return await prepare_receiver_funding(node, work)
    if kind == "SETTLEMENT":
        raise ValueError("SEPARATE_TIN_CREDIT_WORK_RETIRED")
    if kind == "TCAP_EPOCH_ACCOUNTING":
        if remote_url:
            from .verify_remote_prover_work import verify_remote_prover_work
            return await verify_remote_prover_work(node, remote_url, work)
        return await node._verify_private_coordination_work(work)
    if kind == "TIN_OPERATION":
        normalized = node._normalize_tin_operation_input(payload)
        await node.assert_tin_operation_can_enter(normalized)
        return {
            "verifiedPayload": normalized,
            "hasPublicRouteEnvelope": False,
            "verificationType": "TSN_TIN_OPERATION",
        }
    raise ValueError(f"Unsupported Receiver work kind: {kind}")
