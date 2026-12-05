"""Build a local test client with deterministic approved statements."""
import time

import httpx

from settlement.proving.remote.contract import RemoteProver
from settlement.proving.remote.prepare_request import prepare_request


async def async_setup(self) -> None:
    self.key = b"a" * 32
    self.inputs = [f"{value:064x}" for value in range(1, 6)]
    self.request = prepare_request({"id": "epoch-work", "stateVersion": 4}, "epoch", int(time.time()) + 10, {"mock": "observations"})
    self.view = {
        "jobId": self.request.job_id, "workId": self.request.work_id, "workStateVersion": self.request.work_version,
        "workflow": "epoch", "circuit": "tcap_epoch_v1", "expiresAt": self.request.deadline,
        "privateInputRef": "1" * 64, "publicInputs": self.inputs, "memoCommitments": [],
        "transition": {"accountingEpoch": "stable", "total": "3"},
    }
    self.proof = {"publicInputs": self.inputs, "proofA": "a" * 128, "proofB": "b" * 256, "proofC": "c" * 128}
    self.staged = False
    self.jobs = []
    self.prepared_bodies = []
    self.failures = {}
    self.lose_preparation_response = False
    self.lose_after_verification = False
    self.transport_down = False
    self.events = []
    client = httpx.AsyncClient(transport=httpx.MockTransport(self.handle_request), base_url="http://127.0.0.1")
    self.addAsyncCleanup(client.aclose)
    self.remote = RemoteProver(client, "test-node", self.key, poll_interval=0.001)
