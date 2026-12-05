"""Record lease checks and simulate losing authorization to publish."""
from settlement.proving.remote.contract import RemoteProverUnavailable


async def recheck_work(self) -> None:
    self.events.append(("recheck", "work"))
    if self.lose_after_verification and ("verified", "proof") in self.events:
        raise RemoteProverUnavailable("work lease expired")
