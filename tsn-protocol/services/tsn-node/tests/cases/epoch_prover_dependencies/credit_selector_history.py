import base64
import hashlib
from unittest.mock import AsyncMock, Mock

from settlement.accounting.epoch_credits import epoch_credits


async def test_epoch_history_reads_both_private_credit_selectors(self):
    epoch = {"address": "epoch", "asset": "asset", "token": 9, "count": 2}
    tsnp = "synthetic-tsnp"
    accounts = [""] * 16
    accounts[5] = epoch["asset"]
    accounts[14] = epoch["address"]
    parsed = []
    expected = []
    for sequence, selector in ((2, "tin_credit_v1"), (1, "tsn_register_tcap_credit_authorization_v3")):
        data = bytearray(905)
        data[:8] = hashlib.sha256(f"global:{selector}".encode()).digest()[:8]
        data[88:96] = sequence.to_bytes(8, "little")
        data[96:100] = epoch["token"].to_bytes(4, "little")
        data[100:132] = bytes([sequence]) * 32
        data[132:164] = bytes([sequence + 10]) * 32
        parsed.append((2, None, None, None, None, [(tsnp, accounts, bytes(data))]))
        expected.append({"sequence": sequence, "amountCommitment": data[100:132].hex(),
                         "nullifier": data[132:164].hex(), "epoch": epoch["address"]})
    history = {"result": [{"signature": "newer", "err": None}, {"signature": "older", "err": None}]}
    wire = base64.b64encode(b"\x81" + bytes(128)).decode()
    receipt = {"result": {"meta": {"err": None}, "transaction": [wire, "base64"]}}
    rpc = AsyncMock(side_effect=[history, receipt, receipt])

    self.assertEqual(await epoch_credits(rpc, epoch, Mock(side_effect=parsed), tsnp), expected)
