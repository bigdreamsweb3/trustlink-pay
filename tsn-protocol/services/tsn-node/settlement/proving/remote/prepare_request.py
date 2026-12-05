"""Bind a remote preparation identifier to one exact Receiver work generation."""
import hashlib

from .contract import PreparationRequest, RemoteProverError


def prepare_request(work: dict, workflow: str, deadline: int, facts: dict) -> PreparationRequest:
    work_id, version = work.get("id"), work.get("stateVersion")
    if not isinstance(work_id, str) or not work_id.isascii() or type(version) is not int or not 0 < version < 2**64:
        raise RemoteProverError("GPRU_REMOTE_WORK_IDENTITY_INVALID")
    digest = hashlib.sha256(
        f"TSN_GPRU_NODE_WORK_V1\n{workflow}\n{work_id}\n{version}".encode("ascii")
    ).hexdigest()
    return PreparationRequest(digest, work_id, version, deadline, workflow, facts)
