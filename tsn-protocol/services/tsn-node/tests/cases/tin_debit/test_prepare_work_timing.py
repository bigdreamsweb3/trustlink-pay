"""Check concurrent public route reads and private-safe debit phase timing."""
import asyncio
import hashlib
import json
import logging
from unittest.mock import AsyncMock, Mock, call, patch

from settlement.debit.contract import CIRCUIT, PUBLIC_FIELDS
from settlement.debit.prepare_work import prepare_debit_work
from .fixture import fixture


async def test_prepare_work_timing(self):
    node, transition = fixture()
    inputs = transition["proof"]["publicInputs"]
    circuit_hash = hashlib.sha256(
        b"TSN_GPRU_HIDDEN_HEAD_TIN_DEBIT_V1\0"
        + (CIRCUIT / "main.circom").read_bytes()
        + (CIRCUIT / "primitives.circom").read_bytes()
    ).digest()
    key_bytes = bytes(2176)
    key_hash = hashlib.sha256(b"GPRU_TIN_DEBIT_VERIFYING_KEY_V1\0" + key_bytes).digest()
    verifier = bytes(42) + circuit_hash + key_hash + bytes([7, 1]) + key_bytes
    context = {
        "oldRoot": inputs[0], "rootSequence": 4, "tipRoot": inputs[2], "slot": 11,
        "deploymentCommitment": inputs[4], "verifier": verifier, "verifierBump": 7,
        "asset": {"tokenId": 1, "assetEntry": transition["assetEntry"]}, "accounts": transition, "reserve": {},
    }
    payload = {
        "senderTin": "1234567890", "recipientTin": "2345678901", "tokenMintAddress": "synthetic-mint",
        "deploymentCommitment": inputs[4], "amountBaseUnits": "59", "nonce": "32", "amountBlinding": "78",
        "validAfterSlot": "10", "expiresAtSlot": "100", "approval": {"value": "private-approval"},
        "senderOpening": {"value": "private-opening"},
    }
    witness = {}
    for index, field in enumerate(PUBLIC_FIELDS):
        if index < 12:
            witness[field] = int(inputs[index], 16)
        else:
            offset = 12 + (index - 12) * 2
            witness[field] = [int(value, 16) for value in inputs[offset:offset + 2]]
    prepared = {"witness": witness, "ownerMemos": transition["memoPayloads"], "candidate": "synthetic-candidate"}
    response = {**transition["proof"], "verifierBytes": key_bytes.hex(), "verifyingKeyCommitment": key_hash.hex(),
                "circuitCommitment": circuit_hash.hex()}
    process = Mock(returncode=0, communicate=AsyncMock(return_value=(json.dumps(response).encode(), b"")))
    loop = asyncio.get_running_loop()
    sender, recipient = loop.create_future(), loop.create_future()
    node.read_onchain_tin_tip_route = Mock(side_effect=[sender, recipient])
    node.clean_env = Mock(return_value="unused-synthetic-path")
    node.ensure_tip_snapshot = AsyncMock()
    node.solana_rpc = AsyncMock()
    node.get_tins_program_pubkey = Mock()
    node.TSN_LOCAL_FLOW_LOGS = True
    node.logger = logging.getLogger("tests.tin_debit_timing")

    with (
        self.assertLogs(node.logger, "INFO") as timings,
        patch("settlement.debit.prepare_work.read_debit_context", AsyncMock(return_value=context)) as read_context,
        patch("settlement.debit.prepare_work._read_snapshot", return_value={}),
        patch("settlement.debit.prepare_work.prepare_sender_tin_debit", return_value=prepared),
        patch("settlement.debit.prepare_work.publish_debit_candidate") as publish,
        patch("settlement.debit.prove.os", Mock(environ=Mock(get=Mock(return_value="synthetic-configured")))),
        patch("settlement.debit.prove.prover_node_args", return_value=["synthetic-node"]),
        patch("settlement.debit.prove.asyncio.create_subprocess_exec", AsyncMock(return_value=process)),
    ):
        operation = asyncio.create_task(prepare_debit_work(node, {"id": "synthetic-debit", "payload": payload}))
        try:
            await asyncio.sleep(0)
            self.assertEqual(
                node.read_onchain_tin_tip_route.call_args_list,
                [call(payload["senderTin"]), call(payload["recipientTin"])],
            )
            sender.set_result({"tin": payload["senderTin"], "ownerPubkeyHash": "synthetic-owner"})
            recipient.set_result({"tin": payload["recipientTin"]})
            result = await asyncio.wait_for(operation, timeout=5)
        finally:
            if not operation.done():
                operation.cancel()
                await asyncio.gather(operation, return_exceptions=True)

    self.assertEqual(result, {"verifiedPayload": {"tcapTinDebitTransition": transition}, "verificationType": "TSN_TIN_DEBIT_V1"})
    self.assertEqual(read_context.await_args_list, [call(node, "synthetic-mint"), call(node, "synthetic-mint", 11)])
    publish.assert_called_once()
    phases = [record.getMessage() for record in timings.records]
    self.assertEqual(len(phases), 5)
    for line, phase in zip(phases, ("context_routes", "witness", "prover_lock_wait", "prover_child", "post_proof")):
        self.assertRegex(line, rf"^TIN-Debit verification: work_id=synthetic-debit {phase}_ms=\d+$")
