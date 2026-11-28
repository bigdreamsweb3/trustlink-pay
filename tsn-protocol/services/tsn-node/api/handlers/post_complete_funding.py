"""Validate owner-approved bytes then ask Receiver to attach them atomically to the same intent."""
from __future__ import annotations
from asyncio import Event
from logging import Logger
from time import monotonic
from typing import Any, Callable, Protocol
from fastapi import HTTPException
import httpx
from core.schemas.complete_funding_request import CompleteFundingRequest
from networking.solana.funding_blockhash_height import funding_blockhash_height
from networking.solana.funding_blockhash_issuance import FUNDING_BLOCKHASH_READ_TIMEOUT_SECONDS
from .owner_funding_work import owner_funding_work
from verification.work.funding_authorization_preflight import funding_authorization_preflight
from transactions.native.funding.funding_blockhash_context import _funding_blockhash_context
from transactions.native.funding.verify_signed_tcap_deposit_contract import _verify_signed_tcap_deposit_contract

# Leave room for Receiver persistence, the exact-wire simulation and Cranker's 20-block send margin.
MIN_REMAINING_BLOCKS_BEFORE_ATTACHMENT = 40


class Dependencies(Protocol):
    TSN_LOCAL_FLOW_LOGS: bool
    TSN_RECEIVER_NODE_API_KEY: str
    TCAP_PROGRAM_ID: str
    _receiver_funding_wake_event: Event | None
    logger: Logger
    _receiver_work_by_id: Callable[..., Any]
    _verify_ed25519_signature: Callable[..., Any]
    _node_verification_message: Callable[..., Any]
    _node_verification_signing_key: Callable[..., Any]
    _stable_verification_json: Callable[..., Any]
    _read_solana_shortvec: Callable[..., Any]
    _parse_signed_tcap_deposit_instructions: Callable[..., Any]
    _select_tcap_private_funding_deposit: Callable[..., Any]
    funding_root_address: Callable[..., Any]
    receiver_request: Callable[..., Any]
    solana_rpc: Callable[..., Any]


async def post_complete_funding(node: Dependencies, request: CompleteFundingRequest) -> dict[str, Any]:
    owner_lookup_started = monotonic()
    work = await owner_funding_work(node, request)
    owner_lookup_ms = int((monotonic() - owner_lookup_started) * 1000)
    if work.get("authorizationPayloadCommitment") != request.authorizationPayloadCommitment:
        raise HTTPException(409, "FUNDING_AUTHORIZATION_COMMITMENT_MISMATCH")
    payload = work.get("payload") or {}
    already_attached = work.get("fundingPhase") == "SIGNED_DEPOSIT"
    if already_attached:
        if (payload.get("senderSignedFundingTransaction") != request.senderFundingDepositTxB64
            or payload.get("senderFundingBlockhashContext") != request.senderFundingBlockhashContext.model_dump()):
            raise HTTPException(409, "FUNDING_ATTACHMENT_CONFLICT")
    else:
        if work.get("status") != "FUNDING_READY" or work.get("fundingPhase") != "AUTHORIZATION":
            raise HTTPException(409, "FUNDING_NOT_READY")
        if work.get("stateVersion") != request.expectedStateVersion:
            raise HTTPException(409, "STALE_STATE_VERSION")
        try:
            preflight = funding_authorization_preflight(node, work)
            context = _funding_blockhash_context(node, request.senderFundingDepositTxB64,
                request.senderFundingBlockhashContext.model_dump())
            _verify_signed_tcap_deposit_contract(node, transaction_base64=request.senderFundingDepositTxB64,
                transition=preflight, wallet=request.senderPubkey)
        except ValueError as exc:
            raise HTTPException(422, "SIGNED_FUNDING_DIFFERS_FROM_APPROVAL_OR_READINESS_EXPIRED") from exc
        try:
            height_response = await node.solana_rpc("getBlockHeight",
                [{"commitment": "confirmed", "minContextSlot": context["contextSlot"]}],
                timeout=FUNDING_BLOCKHASH_READ_TIMEOUT_SECONDS)
            height = funding_blockhash_height(height_response)
        except (HTTPException, ValueError) as exc:
            raise HTTPException(503, "FUNDING_BLOCK_HEIGHT_UNAVAILABLE_BEFORE_ATTACHMENT") from exc
        remaining = context["lastValidBlockHeight"] - height
        if remaining < MIN_REMAINING_BLOCKS_BEFORE_ATTACHMENT:
            node.logger.info("TCAP funding refused before attachment: work_id=%r context_slot=%d observed_height=%d remaining_blocks=%d minimum_remaining_blocks=%d",
                request.workId, context["contextSlot"], height, remaining, MIN_REMAINING_BLOCKS_BEFORE_ATTACHMENT)
            raise HTTPException(409, "FUNDING_BLOCKHASH_TOO_OLD_BEFORE_ATTACHMENT")
    attachment_started = monotonic()
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            response = await node.receiver_request(client, "POST", "/api/internal/node/work/funding",
                headers={"x-api-key": node.TSN_RECEIVER_NODE_API_KEY, "content-type": "application/json"},
                json={"id": request.workId, "expectedVersion": request.expectedStateVersion,
                    "authorizationPayloadCommitment": request.authorizationPayloadCommitment,
                    "senderSignedFundingTransaction": request.senderFundingDepositTxB64,
                    "senderFundingBlockhashContext": request.senderFundingBlockhashContext.model_dump()})
    except (httpx.RequestError, RuntimeError) as exc:
        raise HTTPException(503, "FUNDING_ATTACHMENT_OUTCOME_UNKNOWN_CHECK_SAME_WORK") from exc
    if response.is_error:
        raise HTTPException(response.status_code, "FUNDING_ATTACHMENT_REFUSED_CHECK_SAME_WORK")
    try:
        result = response.json()
    except ValueError as exc:
        raise HTTPException(503, "FUNDING_ATTACHMENT_OUTCOME_UNKNOWN_CHECK_SAME_WORK") from exc
    attached = result.get("work") if isinstance(result, dict) else None
    if not response.is_success or not isinstance(attached, dict):
        raise HTTPException(503, "FUNDING_ATTACHMENT_OUTCOME_UNKNOWN_CHECK_SAME_WORK")
    state_version = attached.get("stateVersion")
    status = attached.get("status")
    if (attached.get("id") != request.workId or attached.get("kind") != "AUTHORIZED_FUNDING"
        or attached.get("authorizationPayloadCommitment") != request.authorizationPayloadCommitment
        or attached.get("fundingPhase") != "SIGNED_DEPOSIT"
        or type(state_version) is not int or state_version < 1
        or (not already_attached and state_version <= request.expectedStateVersion)
        or not isinstance(status, str) or not status):
        raise HTTPException(503, "FUNDING_ATTACHMENT_OUTCOME_UNKNOWN_CHECK_SAME_WORK")
    wake = node._receiver_funding_wake_event
    if status == "RECEIVED" and wake is not None:
        wake.set()
    if node.TSN_LOCAL_FLOW_LOGS:
        node.logger.info("TCAP funding attachment: work_id=%r owner_lookup_ms=%d receiver_attach_ms=%d",
                         request.workId, owner_lookup_ms, int((monotonic() - attachment_started) * 1000))
    return {"workId": request.workId, "stateVersion": state_version, "status": status, "fundingPhase": "SIGNED_DEPOSIT"}
