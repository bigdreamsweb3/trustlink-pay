from unittest.mock import AsyncMock, patch
from server import runtime as server


async def test_pending_owner_wire_is_refused_before_verification(self):
    with patch.object(server, '_verify_payment_authorization_from_signed_message', AsyncMock()) as authorization, patch.object(server, '_simulate_owner_signed_tcap_deposit', AsyncMock()) as simulation:
        with self.assertRaisesRegex(ValueError, 'senderFundingDepositPermit'):
            await server._verify_receiver_work({**self.work, 'status': 'NODE_VERIFYING'})
        authorization.assert_not_awaited()
        simulation.assert_not_awaited()
