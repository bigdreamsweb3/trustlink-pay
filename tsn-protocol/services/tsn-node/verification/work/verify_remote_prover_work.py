"""Dispatch a held Receiver lease to the local proving integration."""
import os
import re
import time
from functools import partial
from typing import Any, Callable, Protocol

import httpx
from fastapi import HTTPException

from settlement.proving.remote.contract import RemoteProver, RemoteProverUnavailable
from .recheck_remote_work import recheck_remote_work


class Dependencies(Protocol):
    TSN_NODE_ID: str
    RECEIVER_NODE_WORK_TIMEOUT: float
    _receiver_work_by_id: Callable[..., Any]


async def verify_remote_prover_work(
    node: Dependencies, url: str, work: dict, funding: dict | None = None,
) -> dict:
    try:
        origin = httpx.URL(url)
    except httpx.InvalidURL:
        raise HTTPException(503, "GPRU_REMOTE_CONFIGURATION_INVALID") from None
    requester = os.environ.get("GPRU_PROVER_REQUESTER", "")
    key = os.environ.get("GPRU_PROVER_AUTH_KEY_HEX", "")
    if (origin.scheme != "http" or origin.host not in ("127.0.0.1", "::1")
            or origin.path != "/" or origin.query or origin.userinfo or origin.fragment
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", requester)
            or not re.fullmatch(r"[0-9a-f]{64}", key)):
        raise HTTPException(503, "GPRU_REMOTE_CONFIGURATION_INVALID")
    deadline = int(time.time() + min(540, node.RECEIVER_NODE_WORK_TIMEOUT - 10))
    lease = work.get("nodeLease") or {}
    version = work.get("stateVersion")
    if (type(version) is not int or version <= 0 or lease.get("version") != version
            or lease.get("leaseId") != work.get("id") or lease.get("owner") != node.TSN_NODE_ID):
        raise HTTPException(503, "GPRU_REMOTE_WORK_LEASE_CHANGED")

    recheck_work = partial(recheck_remote_work, node, work, lease)
    await recheck_work()
    async with httpx.AsyncClient(base_url=origin, trust_env=False, follow_redirects=False) as client:
        remote = RemoteProver(client, requester, bytes.fromhex(key))
        try:
            if work["kind"] == "AUTHORIZED_FUNDING":
                from verification.work.prepare_receiver_funding import prepare_receiver_funding
                return await prepare_receiver_funding(node, work)
            if work["kind"] == "TIN_DEBIT":
                from settlement.proving.remote.prove_remote_debit import prove_remote_debit
                return await prove_remote_debit(node, remote, work, deadline, recheck_work)
            if work["kind"] == "TCAP_EPOCH_ACCOUNTING":
                from settlement.proving.remote.prove_remote_epoch import prove_remote_epoch
                return await prove_remote_epoch(node, remote, work, deadline, recheck_work)
        except RemoteProverUnavailable as error:
            raise HTTPException(503, str(error)) from None
    raise ValueError("GPRU_REMOTE_WORK_KIND_INVALID")
