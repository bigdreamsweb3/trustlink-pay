import base64
import hashlib
from unittest.mock import AsyncMock

from app.solana_pubkey import Pubkey
from security.cryptography.gpru_contract import BABYJUB_FIELD
from settlement.accounting.read_epoch import read_epoch
from settlement.funding.funding_contract import TCAP_PROGRAM


async def test_epoch_reader_accepts_full_pending_payout(self):
    reserve = self.records[3]
    reserve[148:156] = bytes(8)
    reserve.extend(b"TCAPEXT1" + bytes(16) + (40).to_bytes(8, "little") + bytes([1]) * 32)

    epoch_address, bump = Pubkey.find_program_address(
        [b"tcap:credit-epoch:v1", bytes(self.asset), bytes(8)], Pubkey.from_string(TCAP_PROGRAM)
    )
    seed_hash = hashlib.sha256(b"TSN_TCAP_CREDIT_EPOCH_V1\0" + bytes(epoch_address)).digest()
    seed = (int.from_bytes(seed_hash, "big") % BABYJUB_FIELD).to_bytes(32, "big")
    epoch = bytearray(136)
    epoch[:8] = hashlib.sha256(b"account:TcapCreditEpochV1").digest()[:8]
    epoch[8:11] = bytes([1, 0, bump])
    epoch[11:43] = bytes(self.asset)
    epoch[51:55] = (7).to_bytes(4, "little")
    epoch[55:87] = seed
    epoch[87:119] = (1).to_bytes(32, "big")
    epoch[119:127] = (2).to_bytes(8, "little")
    rpc = AsyncMock(side_effect=[
        {"result": {"value": {"owner": TCAP_PROGRAM, "data": [base64.b64encode(data).decode(), "base64"]}}}
        for data in (reserve, epoch)
    ])

    current = await read_epoch(rpc, str(self.asset), str(self.reserve))
    self.assertEqual(current["address"], str(epoch_address))
    self.assertEqual(current["count"], 2)
    self.assertEqual(current["token"], 7)
    self.assertEqual(current["digest"], epoch[87:119].hex())
