"""Node-side transport, immutable statement identity and safe Prover errors."""
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

import httpx


CIRCUITS = {
    "credit": ("hidden_head_v1", 13, slice(2, 3)),
    "debit": ("hidden_head_tin_debit_v1", 26, slice(12, 14)),
    "epoch": ("tcap_epoch_v1", 5, slice(0, 0)),
}
FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617
MAX_ATTEMPTS = 3
MAX_ATTEMPT_SECONDS = 120
MAX_RESPONSE_BYTES = 32 * 1024
ROUTE_FIELDS = (
    "lookupCommitment", "gpruElgamalKeyCommitment", "gpruBalanceScanPublicKeyX",
    "gpruBalanceScanPublicKeyY", "policyCommitment", "gpruElgamalPublicKey", "ownerPubkeyHash",
)


@dataclass(frozen=True)
class RemoteProver:
    client: httpx.AsyncClient
    requester: str
    key: bytes = field(repr=False)
    request_timeout: float = 20
    poll_interval: float = 0.75


@dataclass(frozen=True)
class PreparationRequest:
    job_id: str
    work_id: str
    work_version: int
    deadline: int
    workflow: str
    facts: dict[str, Any] = field(repr=False)


VerifyStatement = Callable[[dict, list[str]], Awaitable[None]]
VerifyProof = Callable[[dict, dict, list[str]], Awaitable[Any]]
RecheckWork = Callable[[], Awaitable[None]]


class RemoteProverError(RuntimeError):
    """A local validation or transport failure with no response/body data."""


class RemoteProverUnavailable(RemoteProverError):
    """The current work generation can retry after a temporary failure."""
