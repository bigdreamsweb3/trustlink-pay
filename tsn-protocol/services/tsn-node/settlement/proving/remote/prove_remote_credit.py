"""Resolve the original signed funding and independently enroll the credit statement."""
import os
from functools import partial
from pathlib import Path
from typing import Any, Callable, Protocol

from .contract import RecheckWork, RemoteProver
from .credit_statement import credit_statement
from .prepare_request import prepare_request
from .route_facts import route_facts
from .run_prover import run_prover
from .verified_credit import verified_credit


class CreditDependencies(Protocol):
    TCAP_PROGRAM_ID: str
    _settlement_funding_context: Callable[..., Any]
    read_onchain_tin_tip_route: Callable[..., Any]
    _assert_recipient_hash_matches_owner: Callable[..., Any]
    _read_tcap_shared_replay_root: Callable[..., Any]
    _read_gpru_proof_accounts: Callable[..., Any]
    read_funding_root: Callable[..., Any]
    ensure_funding_snapshot: Callable[..., Any]
    ensure_tip_snapshot: Callable[..., Any]
    select_funding_root: Callable[..., Any]
    get_tins_program_pubkey: Callable[..., Any]
    _current_credit_epoch: Callable[..., Any]
    _assert_tcap_credit_transport_capacity: Callable[..., Any]
    _validate_tcap_credit_digest: Callable[..., Any]
    _assert_tcap_gpru_credit_program_preconditions: Callable[..., Any]
    validate_transaction_record_v1: Callable[..., Any]
    prove_hidden_head_credit: Callable[..., Any]
    solana_rpc: Callable[..., Any]
    clean_env: Callable[..., Any]


async def prove_remote_credit(
    node: CreditDependencies, remote: RemoteProver, work: dict, funding: dict, deadline: int,
    recheck_work: RecheckWork,
) -> dict:
    request, asset, funding_context = await node._settlement_funding_context(funding)
    route = await node.read_onchain_tin_tip_route(request.recipientTin)
    if not route:
        raise ValueError("Settlement recipient has no active TIP route")
    node._assert_recipient_hash_matches_owner(request.recipientHash, route["ownerPubkeyHash"])
    root, old_root, sequence = await node._read_tcap_shared_replay_root()
    tip, verifier, bump = await node._read_gpru_proof_accounts()
    funding_root = await node.read_funding_root(node.solana_rpc, node.TCAP_PROGRAM_ID)
    if funding_root["address"] != funding_context["depositAccounts"]["fundingRootAccount"] or not funding_root["count"]:
        raise ValueError("TCAP credit funding membership account differs from the confirmed deposit")
    # Synchronize only chain-derived public snapshots. The Prover resolves all paths.
    directory = node.clean_env(os.environ.get("GPRU_HIDDEN_HEAD_WITNESS_DIR"))
    if not directory:
        raise RuntimeError("GPRU_HIDDEN_HEAD_WITNESS_UNAVAILABLE")
    await node.ensure_funding_snapshot(Path(directory), funding_root, node.solana_rpc, node.TCAP_PROGRAM_ID)
    await node.ensure_tip_snapshot(Path(directory), tip, node.solana_rpc, tip_program=node.get_tins_program_pubkey())
    slot_result = await node.solana_rpc("getSlot", [{"commitment": "confirmed"}])
    slot = int(slot_result.get("result") or 0)
    ttl = int(os.environ.get("TSN_GPRU_CREDIT_TTL_SLOTS", "2000"))
    if not 0 < slot < 2**64 - ttl or not 1 <= ttl <= 10_000 or not 0 <= sequence < 2**64 - 1:
        raise ValueError("TCAP credit validity or root sequence is unavailable")
    deposit = funding_context["depositAccounts"]
    epoch, _ = await node._current_credit_epoch(asset["assetEntry"], deposit["reserveState"])
    facts = {
        "route": route_facts(route), "recipientHash": route["ownerPubkeyHash"],
        "fundingNote": request.fundingNote, "fundingRoot": funding_root["root"],
        "fundingCount": funding_root["count"], "fundingRootAccount": funding_root["address"],
        "commitmentRoot": root, "previousTcapRoot": old_root.hex(), "tipRoot": tip,
        "rootSequence": str(sequence), "slot": str(slot), "ttlSlots": ttl,
        "depositAmountBaseUnits": funding_context["depositAmountBaseUnits"],
        "tokenId": asset["tokenId"], "accountingEpoch": epoch,
        "tcapConfig": deposit["config"], "assetEntry": asset["assetEntry"], "reserveState": deposit["reserveState"],
    }
    staged = prepare_request(work, "credit", deadline, facts)
    return await run_prover(
        remote, staged, partial(credit_statement, node, facts, funding_context["nullifier"], funding_root),
        partial(verified_credit, node, tip, verifier, bump), recheck_work,
    )
