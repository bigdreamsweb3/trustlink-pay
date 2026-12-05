"""Collect canonical epoch observations and independently verify a remote aggregate proof."""
from functools import partial
from typing import Any, Callable, Protocol

from private_credit_coordination import PrivateCreditWait

from .contract import RecheckWork, RemoteProver
from .epoch_statement import epoch_statement
from .prepare_request import prepare_request
from .run_prover import run_prover
from .verified_epoch import verified_epoch


class EpochDependencies(Protocol):
    TSN_PROGRAM_ID: str
    _parse_solana_v1_message: Callable[..., Any]
    epoch_credits: Callable[..., Any]
    prove_epoch: Callable[..., Any]
    read_epoch: Callable[..., Any]
    solana_rpc: Callable[..., Any]


async def prove_remote_epoch(
    node: EpochDependencies, remote: RemoteProver, work: dict, deadline: int, recheck_work: RecheckWork,
) -> dict:
    payload = work["payload"]
    epoch = await node.read_epoch(node.solana_rpc, payload["assetEntry"], payload["reserveState"])
    if payload["accountingEpoch"] != epoch["address"]:
        raise ValueError("TCAP_EPOCH_ALREADY_ACCOUNTED")
    if not 2 <= epoch["count"] <= 64:
        raise PrivateCreditWait("TCAP_EPOCH_REQUIRES_COMPLETE_GROUP")
    credits = await node.epoch_credits(node.solana_rpc, epoch, node._parse_solana_v1_message, node.TSN_PROGRAM_ID)
    facts = {
        "address": epoch["address"], "seed": epoch["seed"], "digest": epoch["digest"],
        "count": epoch["count"], "tokenId": epoch["token"], "credits": credits,
    }
    request = prepare_request(work, "epoch", deadline, facts)
    return await run_prover(
        remote, request, partial(epoch_statement, epoch), partial(verified_epoch, node, epoch, payload),
        recheck_work,
    )
