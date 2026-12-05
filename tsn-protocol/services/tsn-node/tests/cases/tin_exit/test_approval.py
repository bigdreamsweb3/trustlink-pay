"""Verify the SDK approval vector and reject changed payment terms and context."""
import json
from pathlib import Path

from settlement.exit.build_approval_message import build_tin_exit_approval_message_v1
from settlement.exit.contract import TinExitContextV1
from settlement.exit.verify_approval import verify_tin_exit_approval_v1


def test_approval(self):
    vector_path = Path(__file__).resolve().parents[5] / "contracts" / "fixtures" / "tin-exit-approval-v1.json"
    vector = json.loads(vector_path.read_text(encoding="utf8"))
    approval = vector["approval"]
    signature = {name: vector[name] for name in ("ownerPublicKey", "signature")}
    expected = {name: approval[name] for name in TinExitContextV1.__required_keys__}
    kwargs = {"expected": expected, "expected_owner_commitment": vector["ownerCommitment"],
              "now_seconds": vector["nowSeconds"], "current_slot": vector["currentSlot"]}
    message = build_tin_exit_approval_message_v1(approval)
    self.assertEqual(message, "\n".join(vector["message"]).encode("ascii"))
    verify_tin_exit_approval_v1(approval, signature, **kwargs)
    for field, changed in (
        ("amountBaseUnits", "1"), ("balance", str(int(approval["balance"]) + 1)),
        ("blinding", "12"), ("nonce", "01" * 32),
        ("expiresAt", str(int(approval["expiresAt"]) - 1)),
        ("expiresAtSlot", str(int(approval["expiresAtSlot"]) - 1)),
    ):
        with self.subTest(field=field), self.assertRaisesRegex(ValueError, "signature does not bind"):
            verify_tin_exit_approval_v1({**approval, field: changed}, signature, **kwargs)
    for field, changed in (
        ("senderTin", "0001234568"), ("routeKeyCommitment", "08" * 32), ("tokenId", 2),
        ("tokenDecimals", 8), ("ownerSequence", "2"), ("previousMemoCommitment", "02" * 32),
        ("deploymentCommitment", "03" * 32),
    ):
        with self.subTest(expected_field=field), self.assertRaisesRegex(ValueError, "authenticated sender or deployment"):
            verify_tin_exit_approval_v1(approval, signature, **{**kwargs, "expected": {**expected, field: changed}})
    for now in (vector["nowSeconds"] - 1, int(approval["expiresAt"])):
        with self.subTest(now=now), self.assertRaisesRegex(ValueError, "expiry"):
            verify_tin_exit_approval_v1(approval, signature, **{**kwargs, "now_seconds": now})
    for slot in (int(approval["validAfterSlot"]) - 1, int(approval["expiresAtSlot"]) + 1):
        with self.subTest(slot=slot), self.assertRaisesRegex(ValueError, "slot interval"):
            verify_tin_exit_approval_v1(approval, signature, **{**kwargs, "current_slot": slot})
    with self.assertRaisesRegex(ValueError, "registered sender owner"):
        verify_tin_exit_approval_v1(approval, signature, **{**kwargs, "expected_owner_commitment": "00" * 32})
    with self.assertRaisesRegex(ValueError, "associated token account"):
        verify_tin_exit_approval_v1({**approval, "destinationOwner": approval["tokenMintAddress"]}, signature, **kwargs)
    with self.assertRaisesRegex(ValueError, "unsupported field set"):
        verify_tin_exit_approval_v1({**approval, "action": "Credit"}, signature, **kwargs)
