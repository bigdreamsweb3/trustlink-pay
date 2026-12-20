import base64
from unittest.mock import AsyncMock, patch

from server import runtime as server


async def test_atomic_deposit_membership_root_is_encoded_before_comparison(self):
    post_deposit_root = "04" * 32
    transition = {
        **self.transition,
        "atomicDeposit": True,
        "fundingBaseCount": str(self.funding_state["count"]),
        "fundingBaseRoot": self.funding_state["root"],
        "proof": {"publicInputs": ["01" * 32] * 12 + [post_deposit_root]},
    }
    response = {
        "result": {
            "context": {"slot": 50},
            "value": [
                {"owner": server.TCAP_PROGRAM_ID, "data": [base64.b64encode(data).decode(), "base64"]}
                for data in self.records
            ],
        },
    }
    funding_context = {
        "fundingNoteCommitment": "02" * 32,
        "tokenId": 7,
        "depositAmountBaseUnits": "1000",
    }
    membership = {"fundingRoot": int(post_deposit_root, 16), "fundingIndex": 1, "fundingSiblings": [0] * 32}
    with patch.object(server, "solana_rpc", new=AsyncMock(return_value=response)), \
         patch.object(server, "ensure_funding_snapshot", new=AsyncMock(return_value={"root": self.funding_state["root"], "leaves": [], "published": False})), \
         patch.object(server, "funding_membership_after_deposit", return_value=membership):
        await server._assert_tcap_gpru_credit_program_preconditions(transition, funding_context)
