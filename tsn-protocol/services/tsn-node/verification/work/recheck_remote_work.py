"""Require the same active Receiver work generation before proving or publishing."""
from datetime import datetime, timezone

from fastapi import HTTPException


async def recheck_remote_work(node, work: dict, lease: dict) -> None:
    current = await node._receiver_work_by_id(work["id"])
    active = current.get("nodeLease") or {}
    try:
        expires = datetime.fromisoformat(str(active.get("expiresAt") or "").replace("Z", "+00:00"))
        live = expires > datetime.now(timezone.utc)
    except (TypeError, ValueError):
        live = False
    if (not live or current.get("status") != "NODE_VERIFYING"
            or any(current.get(key) != work[key] for key in ("id", "kind", "stateVersion", "payloadCommitment"))
            or active.get("owner") != node.TSN_NODE_ID or active.get("leaseId") != lease["leaseId"]
            or active.get("version") != lease["version"]):
        raise HTTPException(503, "GPRU_REMOTE_WORK_LEASE_CHANGED")
