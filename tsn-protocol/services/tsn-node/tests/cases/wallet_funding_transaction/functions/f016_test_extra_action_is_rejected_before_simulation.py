from server import runtime as server
from cases.wallet_funding_transaction.functions.f003_signed_wire import signed_wire

async def test_extra_action_is_rejected_in_historical_receipt(self):
    wire, _ = signed_wire([self.deposit, ('11111111111111111111111111111111', [], bytes(12))], self.key)
    with self.assertRaisesRegex(ValueError, 'unsupported additional'):
        server._verify_signed_tcap_deposit_contract(transaction_base64=wire, transition=self.context,
            wallet=self.wallet, confirmed_history=True)
