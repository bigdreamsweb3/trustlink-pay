from .make_ports import make_ports
from .run_cycle import run_cycle


async def test_fair_order(self):
    node = make_ports(normal=[{"id": "accounting"}, {"id": "tin"}])
    await run_cycle(node)
    self.assertEqual(node.events, ["coordinate", "normal-claim", "verify:accounting",
                                   "coordinate", "normal-claim", "verify:tin",
                                   "coordinate", "normal-claim"])
    self.assertEqual([work["id"] for work in node.processed], ["accounting", "tin"])
    self.assertEqual(node.requests[0], {"nodeId": "synthetic-node", "supportedKinds": ["TIN_OPERATION", "TIN_DEBIT", "TCAP_EPOCH_ACCOUNTING"]})
