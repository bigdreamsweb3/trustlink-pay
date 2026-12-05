"""Bind the pre-proof aggregate statement to the independently read TCAP epoch."""
from settlement.witness.hex_field import hex_field

from .contract import RemoteProverError


async def epoch_statement(epoch: dict, transition: dict, inputs: list[str]) -> None:
    total = transition.get("total")
    if (set(transition) != {"accountingEpoch", "total"} or transition["accountingEpoch"] != epoch["address"]
        or not isinstance(total, str) or not total.isascii() or not total.isdecimal()
        or len(total) > 20 or not 0 < int(total) < 2**64 or str(int(total)) != total
        or inputs != [epoch["seed"], epoch["digest"], hex_field(int(total)),
                      hex_field(epoch["count"]), hex_field(epoch["token"])]):
        raise RemoteProverError("GPRU_REMOTE_EPOCH_STATEMENT_MISMATCH")
