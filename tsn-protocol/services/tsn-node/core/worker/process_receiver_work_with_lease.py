"""_process_receiver_work_with_lease: extracted async component.

Inputs and outputs retain the annotations and validation below. Dependencies are
explicit structural ports; raised errors retain the original contract.
"""
from __future__ import annotations
from datetime import datetime, timedelta, timezone
from functools import partial
from .process_receiver_work_with_lease_keep_lease import process_receiver_work_with_lease_keep_lease
from .renew_receiver_node_lease import RECEIVER_NODE_LEASE_RENEW_TIMEOUT
from typing import Any
import asyncio
import httpx
from typing import Any, Callable, Protocol

class Dependencies(Protocol):
    RECEIVER_NODE_LEASE_RENEW_INTERVAL: Any
    RECEIVER_NODE_WORK_TIMEOUT: Any
    TSN_NODE_ID: str
    _renew_receiver_node_lease: Callable[..., Any]
    _verify_and_report_receiver_work: Callable[..., Any]


async def _process_receiver_work_with_lease(node: Dependencies, client: httpx.AsyncClient, headers: dict[str, str], work: dict[str, Any]) -> None:
    lease = work.get("nodeLease")
    work_id = work.get("id")
    version = work.get("stateVersion")
    can_reuse_claim = False
    if (work.get("kind") == "AUTHORIZED_FUNDING" and work.get("fundingPhase") == "SIGNED_DEPOSIT"
            and work.get("status") == "NODE_VERIFYING" and isinstance(work_id, str) and work_id
            and type(version) is int and version > 0 and isinstance(lease, dict)
            and lease.get("owner") == node.TSN_NODE_ID and lease.get("leaseId") == work_id
            and type(lease.get("version")) is int and lease["version"] == version):
        try:
            expires_at = datetime.fromisoformat(str(lease.get("expiresAt") or "").replace("Z", "+00:00"))
            renewal_headroom = node.RECEIVER_NODE_LEASE_RENEW_INTERVAL + RECEIVER_NODE_LEASE_RENEW_TIMEOUT
            can_reuse_claim = expires_at > datetime.now(timezone.utc) + timedelta(seconds=renewal_headroom)
        except (TypeError, ValueError):
            pass
    # A fresh signed-deposit claim already grants this generation; start exact-wire
    # simulation immediately when the scheduled renewal can finish before expiry.
    if not can_reuse_claim:
        await node._renew_receiver_node_lease(client, headers, work)

    keep_lease = partial(process_receiver_work_with_lease_keep_lease, node, client, headers, work)

    operation = asyncio.create_task(node._verify_and_report_receiver_work(client, headers, work))
    renewal = asyncio.create_task(keep_lease())
    try:
        done, _ = await asyncio.wait({operation, renewal}, timeout=node.RECEIVER_NODE_WORK_TIMEOUT,
                                     return_when=asyncio.FIRST_COMPLETED)
        if operation in done:
            operation.result()
        elif renewal in done:
            renewal.result()
        else:
            raise TimeoutError("TSN_RECEIVER_NODE_WORK_TIMEOUT: verification exceeded its processing window")
    finally:
        # Lease loss cancels proving/reporting; normal completion cancels renewal.
        # The prover's cancellation handler terminates its child process.
        for task in (operation, renewal):
            if not task.done():
                task.cancel()
        await asyncio.gather(operation, renewal, return_exceptions=True)
