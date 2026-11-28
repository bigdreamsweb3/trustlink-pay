from app.solana_pubkey import _encode_base58
from cases.wallet_funding_transaction.functions.f003_signed_wire import signed_wire
from hashlib import sha256
from server import runtime as server

async def test_confirmed_receipt_requires_exact_wallet_wire_and_signature(self):
    receipt = await self.confirm()
    self.assertEqual(receipt, {'signature': self.signature, 'slot': 123, 'amountBaseUnits': '1000000', 'mint': self.payload['tokenMintAddress']})
    self.work['result']['signature'] = _encode_base58(bytes([91]) * 64)
    with self.assertRaisesRegex(ValueError, 'signature does not match'):
        await self.confirm()

    program, accounts, data = self.deposit
    old_selector = sha256(b'global:deposit_private_funding_v1').digest()[:8]
    historical_wire, historical_signature = signed_wire([(program, accounts, old_selector + data[8:])], self.key)
    with self.assertRaisesRegex(ValueError, 'exactly one TCAP reserve deposit'):
        server._verify_signed_tcap_deposit_contract(
            transaction_base64=historical_wire, transition=self.context, wallet=self.wallet,
        )
    self.payload['senderSignedFundingTransaction'] = historical_wire
    self.work['result']['signature'] = historical_signature
    self.tx['result']['transaction'] = [historical_wire, 'base64']
    self.assertEqual((await self.confirm())['signature'], historical_signature)
