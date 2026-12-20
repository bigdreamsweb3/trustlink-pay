from unittest.mock import AsyncMock
from unittest.mock import patch
from server import runtime as server
from cases.staged_funding.functions.signed_permit_attachment import signed_permit_attachment

async def test_node_verifies_permit_without_simulating_an_owner_wire(self):
    permit = signed_permit_attachment(self).model_dump()
    payload = {**self.payload, 'senderFundingDepositPermit': permit}
    del payload['senderSignedFundingTransaction'], payload['senderFundingBlockhashContext']
    with patch.object(server, '_verify_payment_authorization_from_signed_message', AsyncMock()) as authorization, \
            patch.object(server, '_simulate_owner_signed_tcap_deposit', AsyncMock()) as simulation, \
            patch.object(server, '_node_verification_signing_key', return_value=self.key):
        result = await server._verify_receiver_work({**self.work, 'status': 'NODE_VERIFYING', 'payload': payload})
        authorization.assert_not_awaited()
        simulation.assert_not_awaited()
    self.assertEqual(result['verifiedPayload']['senderFundingDepositPermit'], permit)
    self.assertEqual(result['verificationType'], 'TSN_TCAP_GPRU_CREDIT_INTENT_V1')
