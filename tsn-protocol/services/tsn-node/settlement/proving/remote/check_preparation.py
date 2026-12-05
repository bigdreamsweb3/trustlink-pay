"""Check the returned preparation identity and canonical proof-statement encoding."""
import re

from .contract import CIRCUITS, FIELD, PreparationRequest, RemoteProverError


def check_preparation(request: PreparationRequest, view: dict, *, restored: bool) -> tuple[dict, dict]:
    circuit, length, memo_range = CIRCUITS[request.workflow]
    expected = {
        "jobId": request.job_id,
        "workId": request.work_id,
        "workStateVersion": request.work_version,
        "workflow": request.workflow,
        "circuit": circuit,
    }
    expires = view.get("expiresAt")
    digest = view.get("privateInputRef")
    public = view.get("publicInputs")
    transition = view.get("transition")
    if (any(wanted != view.get(name) or type(wanted) is not type(view[name])
            for name, wanted in expected.items())
        or type(expires) is not int or expires <= 0 or (not restored and expires != request.deadline)
        or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
        or not isinstance(public, list) or len(public) != length
        or any(not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value)
               or int(value, 16) >= FIELD for value in public)
        or view.get("memoCommitments") != public[memo_range]
        or not isinstance(transition, dict)):
        raise RemoteProverError("GPRU_REMOTE_PREPARATION_BINDING_MISMATCH")
    statement = {
        **expected, "expiresAt": expires, "privateInputRef": digest,
        "publicInputs": list(public), "memoCommitments": public[memo_range],
    }
    return statement, transition
