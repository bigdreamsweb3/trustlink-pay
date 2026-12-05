"""Reject unbound job responses before polling, retrying or verifying a proof."""
import re

from .contract import MAX_ATTEMPTS, RemoteProverError


def check_job(statement: dict, job: dict, expected_attempt: int | None = None) -> str:
    fields = {
        **{key: value for key, value in statement.items() if key not in ("publicInputs", "expiresAt")},
        "statementPublicInputs": statement["publicInputs"],
    }
    deadline, attempt = job.get("expiresAt"), job.get("attempt")
    if (any(value != job.get(key) or type(value) is not type(job[key]) for key, value in fields.items())
        or type(deadline) is not int or not 0 < deadline <= statement["expiresAt"]
        or type(attempt) is not int or not 1 <= attempt <= MAX_ATTEMPTS
        or (expected_attempt is not None and attempt != expected_attempt)):
        raise RemoteProverError("GPRU_REMOTE_JOB_BINDING_MISMATCH")
    status = job.get("status")
    if status == "completed":
        proof = job.get("proof")
        if (not isinstance(proof, dict) or set(proof) != {"publicInputs", "proofA", "proofB", "proofC"}
            or proof["publicInputs"] != statement["publicInputs"]
            or any(not isinstance(proof[name], str)
                   or not re.fullmatch(f"[0-9a-f]{{{size}}}", proof[name])
                   for name, size in (("proofA", 128), ("proofB", 256), ("proofC", 128)))):
            raise RemoteProverError("GPRU_REMOTE_PROOF_BINDING_MISMATCH")
    elif status == "failed":
        if type(job.get("retryable")) is not bool or job.get("code") not in (
            "INPUT_UNAVAILABLE", "INVALID_PRIVATE_INPUT", "EXPIRED", "EXECUTION_FAILED", "INTERRUPTED",
        ):
            raise RemoteProverError("GPRU_REMOTE_JOB_STATUS_INVALID")
    elif status != "running":
        raise RemoteProverError("GPRU_REMOTE_JOB_STATUS_INVALID")
    return status
