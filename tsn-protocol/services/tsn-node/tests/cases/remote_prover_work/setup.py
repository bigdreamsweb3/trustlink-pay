"""Construct one held Receiver work lease and mock the two dispatch paths."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock


def set_up(self) -> None:
    self.work = {
        "id": "epoch-work", "kind": "TCAP_EPOCH_ACCOUNTING", "status": "NODE_VERIFYING",
        "stateVersion": 2, "payload": {}, "payloadCommitment": "ba" * 32,
        "nodeLease": {
            "owner": "node-1", "leaseId": "epoch-work", "version": 2,
            "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat(),
        },
    }
    self.node = SimpleNamespace(
        TSN_NODE_ID="node-1", RECEIVER_NODE_WORK_TIMEOUT=600,
        _receiver_work_by_id=AsyncMock(return_value=self.work),
        _verify_private_coordination_work=AsyncMock(return_value={"selected": "local"}),
    )
    self.settings = {
        "TSN_GPRU_REMOTE_PROVER_URL": "http://127.0.0.1:8170",
        "GPRU_PROVER_REQUESTER": "node-1", "GPRU_PROVER_AUTH_KEY_HEX": "12" * 32,
    }
    self.adapter = "settlement.proving.remote.prove_remote_epoch.prove_remote_epoch"
