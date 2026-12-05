"""Record which independently expected inputs the Node approved."""


async def verify_statement(self, transition: dict, inputs: list[str]) -> None:
    self.events.append(("approved", "statement"))
    self.assertEqual(inputs, self.inputs)
    self.assertEqual(transition, self.view["transition"])
