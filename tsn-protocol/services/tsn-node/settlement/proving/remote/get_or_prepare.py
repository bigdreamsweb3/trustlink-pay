"""Restore the original staged statement or create one for the held work generation."""
import json
import time

from .check_preparation import check_preparation
from .contract import PreparationRequest, RemoteProver, RemoteProverError, RemoteProverUnavailable
from .request_retry import request_retry


async def get_or_prepare(remote: RemoteProver, request: PreparationRequest) -> tuple[dict, dict]:
    path = f"/v1/preparations/{request.job_id}"
    status, view = await request_retry(remote, "GET", path, b"", request.deadline, (200, 404, 409))
    restored = status == 200
    if status == 404:
        body = json.dumps({
            "jobId": request.job_id, "workId": request.work_id, "workStateVersion": request.work_version,
            "expiresAt": request.deadline, "inputs": {request.workflow: request.facts},
        }, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")
        status, view = await request_retry(remote, "POST", "/v1/preparations", body, request.deadline, (200, 409))
        if status == 409:
            status, view = await request_retry(remote, "GET", path, b"", request.deadline, (200, 404, 409))
            restored = status == 200
    if status == 409 and view.get("error") == "SETTLEMENT_PREPARATION_EXPIRED":
        raise RemoteProverUnavailable("GPRU_REMOTE_PREPARATION_EXPIRED")
    if status != 200:
        raise RemoteProverError(f"GPRU_REMOTE_PREPARE_HTTP_{status}")
    statement, transition = check_preparation(request, view, restored=restored)
    if statement["expiresAt"] <= time.time():
        raise RemoteProverUnavailable("GPRU_REMOTE_PREPARATION_EXPIRED")
    return statement, transition
