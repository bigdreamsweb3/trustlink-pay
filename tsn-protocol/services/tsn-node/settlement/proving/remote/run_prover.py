"""Approve a workflow-specific statement, recover bounded attempts, verify and publish."""
import asyncio
import json
import re
import time

from .check_job import check_job
from .contract import (
    CIRCUITS, MAX_ATTEMPTS, MAX_ATTEMPT_SECONDS, PreparationRequest, RecheckWork,
    RemoteProver, RemoteProverError, RemoteProverUnavailable, VerifyProof, VerifyStatement,
)
from .get_or_prepare import get_or_prepare
from .request_retry import request_retry


async def run_prover(
    remote: RemoteProver, request: PreparationRequest, verify_statement: VerifyStatement,
    verify_proof: VerifyProof, recheck_work: RecheckWork,
):
    if (not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", value)
                for value in (request.job_id, request.work_id))
        or type(request.work_version) is not int or not 0 < request.work_version < 2**64
        or type(request.deadline) is not int or request.workflow not in CIRCUITS):
        raise RemoteProverError("GPRU_REMOTE_WORK_IDENTITY_INVALID")
    await recheck_work()
    statement, transition = await get_or_prepare(remote, request)
    deadline = min(request.deadline, statement["expiresAt"])
    await verify_statement(transition, list(statement["publicInputs"]))
    await recheck_work()
    job_path = f"/v1/jobs/{request.job_id}"
    while True:
        status, job = await request_retry(remote, "GET", job_path, b"", deadline, (200, 404))
        if status == 404:
            attempt = 1
        elif status == 200:
            state = check_job(statement, job)
            if state == "completed":
                result = await verify_proof(job["proof"], transition, list(statement["publicInputs"]))
                await recheck_work()
                publish = json.dumps({
                    "attempt": job["attempt"], "privateInputRef": statement["privateInputRef"],
                }, separators=(",", ":")).encode("ascii")
                status, _ = await request_retry(
                    remote, "POST", f"/v1/preparations/{request.job_id}/publish",
                    publish, deadline, (204,),
                )
                if status != 204:
                    raise RemoteProverError(f"GPRU_REMOTE_PUBLISH_HTTP_{status}")
                return result
            if state == "running":
                await asyncio.sleep(min(remote.poll_interval, max(0, deadline - time.time())))
                continue
            if job["retryable"] and job["attempt"] == MAX_ATTEMPTS:
                raise RemoteProverUnavailable("GPRU_REMOTE_JOB_WINDOW_EXHAUSTED")
            if not job["retryable"]:
                raise RemoteProverError("GPRU_REMOTE_JOB_FAILED")
            attempt = job["attempt"] + 1
        else:
            raise RemoteProverError(f"GPRU_REMOTE_JOB_STATUS_HTTP_{status}")
        await recheck_work()
        attempt_deadline = min(deadline, int(time.time()) + MAX_ATTEMPT_SECONDS)
        body = json.dumps({
            **statement, "expiresAt": attempt_deadline, "attempt": attempt, "resultFormat": "solana_groth16",
        }, separators=(",", ":")).encode("ascii")
        status, job = await request_retry(remote, "POST", "/v1/jobs", body, attempt_deadline, (200, 202, 409))
        if status in (200, 202):
            check_job(statement, job, attempt)
        elif status == 409 and job.get("error") == "PROVING_JOB_CONFLICT":
            # A competing request can race between our GET and POST. Check what was accepted.
            status, active = await request_retry(remote, "GET", job_path, b"", deadline, (200,))
            if status != 200:
                raise RemoteProverError("GPRU_REMOTE_SUBMIT_CONFLICT")
            check_job(statement, active)
            if active["attempt"] < attempt:
                raise RemoteProverError("GPRU_REMOTE_SUBMIT_CONFLICT")
        else:
            raise RemoteProverError(f"GPRU_REMOTE_SUBMIT_HTTP_{status}")
