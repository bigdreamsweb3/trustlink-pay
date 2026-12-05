"""Bind approved sender facts to canonical debit context before requesting remote preparation."""
import asyncio
import os
from functools import partial
from pathlib import Path

from settlement.debit.prepare_work import Dependencies as DebitDependencies
from settlement.debit.read_context import read_debit_context

from .contract import RecheckWork, RemoteProver
from .debit_statement import debit_statement
from .prepare_request import prepare_request
from .route_facts import route_facts
from .run_prover import run_prover
from .verified_debit import verified_debit


async def prove_remote_debit(
    node: DebitDependencies, remote: RemoteProver, work: dict, deadline: int, recheck_work: RecheckWork,
) -> dict:
    payload = work["payload"]
    context = await read_debit_context(node, payload["tokenMintAddress"])
    sender, recipient = await asyncio.gather(
        node.read_onchain_tin_tip_route(payload["senderTin"]),
        node.read_onchain_tin_tip_route(payload["recipientTin"]),
    )
    if not sender or not recipient or sender["tin"] == recipient["tin"]:
        raise ValueError("TIN_DEBIT_ROUTES_UNAVAILABLE")
    if payload["deploymentCommitment"] != context["deploymentCommitment"]:
        raise ValueError("TIN_DEBIT_DEPLOYMENT_CHANGED")
    directory = node.clean_env(os.environ.get("GPRU_HIDDEN_HEAD_WITNESS_DIR"))
    if not directory:
        raise RuntimeError("GPRU_HIDDEN_HEAD_WITNESS_UNAVAILABLE")
    await node.ensure_tip_snapshot(
        Path(directory), context["tipRoot"], node.solana_rpc, tip_program=node.get_tins_program_pubkey(),
    )
    facts = {
        **{key: payload[key] for key in (
            "amountBaseUnits", "nonce", "amountBlinding", "deploymentCommitment",
            "validAfterSlot", "expiresAtSlot", "approval", "senderOpening",
        )},
        **{key: context[key] for key in ("oldRoot", "tipRoot", "rootSequence", "reserve")},
        "currentSlot": context["slot"], "tokenId": context["asset"]["tokenId"],
        "expectedDeploymentCommitment": context["deploymentCommitment"],
        "senderRoute": route_facts(sender), "recipientRoute": route_facts(recipient),
    }
    request = prepare_request(work, "debit", deadline, facts)
    return await run_prover(
        remote, request, partial(debit_statement, facts), partial(verified_debit, node, context, payload),
        recheck_work,
    )
