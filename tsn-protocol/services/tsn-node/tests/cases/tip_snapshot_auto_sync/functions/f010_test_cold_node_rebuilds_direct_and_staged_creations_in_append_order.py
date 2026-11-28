

async def test_cold_node_rebuilds_direct_and_staged_creations_in_append_order(self):
    for creation, version in zip(self.receipts.values(), ('legacy', 0, 1), strict=True):
        creation['version'] = version
    await self.sync()
    self.assert_current_snapshot()
