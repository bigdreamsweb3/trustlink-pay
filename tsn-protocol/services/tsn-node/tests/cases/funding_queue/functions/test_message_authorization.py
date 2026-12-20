from .make_ports import make_ports
from .run_cycle import run_cycle


async def test_message_authorization(self):
    node = make_ports()
    await run_cycle(node)
    self.assertEqual(node.events, ["coordinate", "normal-claim"])
    self.assertNotIn("authorization-claim", node.events)
    self.assertEqual(node.requests, [{"nodeId": "synthetic-node", "supportedKinds": ["TIN_OPERATION", "TIN_DEBIT", "TCAP_EPOCH_ACCOUNTING"]}])
