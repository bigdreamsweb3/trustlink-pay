from settlement.accounting.valid_tcap_reserve_layout import valid_tcap_reserve_layout


async def test_reconciled_reserve_credit(self):
    reserve = self.records[3]
    self.assertTrue(valid_tcap_reserve_layout(reserve))

    reserve.extend(b"TCAPEXT1" + (500).to_bytes(8, "little") + (900).to_bytes(8, "little") + (20).to_bytes(8, "little") + bytes([1]) * 32)
    self.assertTrue(valid_tcap_reserve_layout(reserve))
    await self.check()

    max_u64 = ((1 << 64) - 1).to_bytes(8, "little")
    for field, start, end, value in (
        ("discriminator", 0, 8, bytes(8)),
        ("length", 264, 265, b""),
        ("trailing data", 265, 265, b"\0"),
        ("tag", 201, 209, b"INVALID!"),
        ("reconciliation hash", 233, 265, bytes(32)),
        ("native pending", 209, 217, (1001).to_bytes(8, "little")),
        ("native settled", 217, 225, (1001).to_bytes(8, "little")),
        ("gross pending overflow", 225, 233, max_u64),
    ):
        with self.subTest(field=field):
            self.records[3] = reserve[:start] + value + reserve[end:]
            self.assertFalse(valid_tcap_reserve_layout(self.records[3]))
            with self.assertRaisesRegex(ValueError, "TCAP settlement reserve layout"):
                await self.check()
