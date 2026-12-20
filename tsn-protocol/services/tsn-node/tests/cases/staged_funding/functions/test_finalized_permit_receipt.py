"""Exercise a finalized native permit and its funded append without any receipt account."""
import base64
import hashlib
import struct
from unittest.mock import AsyncMock, patch
from nacl.signing import SigningKey
from app.solana_pubkey import Pubkey, _encode_base58
from cases.staged_funding.functions.signed_permit_attachment import signed_permit_attachment
from cases.wallet_funding_transaction.functions.f003_signed_wire import signed_wire
from server import runtime as node
from settlement.funding.funded_leaf import funded_leaf
from settlement.witness.hex_field import hex_field
from transactions.native.funding.verify_native_deposit_permit import verify_native_deposit_permit


async def test_finalized_permit_receipt(self):
    permit = signed_permit_attachment(self)
    terms = permit.terms
    program = node.TCAP_PROGRAM_ID
    parsed = verify_native_deposit_permit(program, permit)
    payer = SigningKey(bytes([19]) * 32)
    ed_program = "Ed25519SigVerify111111111111111111111111111"
    ed_data = struct.pack("<BBHHHHHHH", 1, 0, 48, 65535, 16, 65535, 112, len(parsed.message), 65535)
    ed_data += bytes(Pubkey.from_string(terms.owner)) + parsed.owner_signature + parsed.message
    tc_accounts = [str(Pubkey(bytes(payer.verify_key))), terms.config, terms.assetEntry, terms.target, terms.source,
                   terms.vault, terms.mint, terms.tokenProgram, terms.fundingRoot, parsed.delegate,
                   "Sysvar1nstructions1111111111111111111111111", "11111111111111111111111111111111"]
    selector = hashlib.sha256(b"global:tcap_fund_with_permit_v1").digest()[:8]
    wire, signature = signed_wire([(ed_program, [], ed_data), (program, tc_accounts, selector + parsed.args)], payer)
    wire_bytes = base64.b64decode(wire)
    slot, token_id = 123, 40
    amount = int(terms.amountBaseUnits)
    leaf = funded_leaf(terms.fundingNoteCommitment, token_id, amount)
    event = hashlib.sha256(b"event:PrivateFundingDepositedV1").digest()[:8]
    event += bytes(Pubkey.from_string(terms.fundingRoot)) + bytes(8) + bytes.fromhex(terms.fundingNoteCommitment)
    event += token_id.to_bytes(4, "little") + amount.to_bytes(8, "little") + bytes.fromhex(hex_field(leaf)) + bytes.fromhex(hex_field(1))
    logs = [f"Program {program} invoke [1]", "Program data: " + base64.b64encode(event).decode(), f"Program {program} success"]
    tx = {"slot": slot, "transaction": [wire, "base64"], "meta": {"err": None, "logMessages": logs}}
    result = {
        "stage": "TCAP_FUND_WITH_PERMIT_V1_CONFIRMED", "signature": signature,
        "blockhash": str(Pubkey(bytes([99]) * 32)), "permitDigest": parsed.digest.hex(),
        "lastValidBlockHeight": 300, "wireSha256": hashlib.sha256(wire_bytes).hexdigest(), "wireBytes": len(wire_bytes),
    }
    funding = {"payload": {"senderFundingDepositPermit": permit.model_dump()}, "result": result}
    inputs = {"funding_work": funding, "transition": {**self.context, "tokenId": token_id}, "wallet": self.wallet,
              "token_mint": terms.mint}
    # Only the finalized transaction is read; no per-deposit account is consulted.
    with patch.object(node, "solana_rpc", AsyncMock(return_value={"result": tx})) as rpc:
        receipt = await node._verify_confirmed_tcap_deposit(**inputs)
        self.assertEqual(receipt["signature"], signature)
        rpc.assert_awaited_once()
        self.assertEqual(rpc.await_args.args[0], "getTransaction")
        self.assertEqual(rpc.await_args.args[1][1]["commitment"], "finalized")
    with patch.object(node, "solana_rpc", AsyncMock(return_value={"result": tx})):
        funding["result"] = {**result, "wireSha256": "00" * 32}
        with self.assertRaisesRegex(ValueError, "signed checkpoint"):
            await node._verify_confirmed_tcap_deposit(**inputs)
    funding["result"] = {"stage": "TCAP_FUND_WITH_PERMIT_V1_RECONCILED", "signature": signature,
                         "permitDigest": parsed.digest.hex(), "redeemedSlot": slot}
    static_keys = [tc_accounts[0], ed_program, program, "ComputeBudget111111111111111111111111111111"]
    writable = [tc_accounts[index] for index in (3, 4, 5, 8, 10)]
    readonly = [key for key in tc_accounts[1:] if key not in writable]
    keys = [*static_keys, *writable, *readonly]
    v0 = {"slot": slot, "version": 0, "transaction": {"signatures": [signature], "message": {
        "accountKeys": static_keys, "header": {"numRequiredSignatures": 1}, "instructions": [
            {"programIdIndex": 3, "accounts": [], "data": _encode_base58(bytes([2]) + (400000).to_bytes(4, "little"))},
            {"programIdIndex": 1, "accounts": [], "data": _encode_base58(ed_data)},
            {"programIdIndex": 2, "accounts": [keys.index(key) for key in tc_accounts],
             "data": _encode_base58(selector + parsed.args)},
        ],
    }}, "meta": {**tx["meta"], "loadedAddresses": {"writable": writable, "readonly": readonly}}}
    with patch.object(node, "solana_rpc", AsyncMock(return_value={"result": v0})) as rpc:
        self.assertEqual(await node._verify_confirmed_tcap_deposit(**inputs), receipt)
        self.assertEqual(rpc.await_args_list[0].args[1][1]["encoding"], "json")
    no_event = {**v0, "meta": {**v0["meta"], "logMessages": [logs[0], logs[2]]}}
    with patch.object(node, "solana_rpc", AsyncMock(return_value={"result": no_event})):
        with self.assertRaisesRegex(ValueError, "no matching funded-note append"):
            await node._verify_confirmed_tcap_deposit(**inputs)

