"""Retry a recoverable call with exactly the same body until the work deadline."""
import asyncio
import time

from .contract import RemoteProver, RemoteProverUnavailable
from .request_json import request_json


async def request_retry(
    remote: RemoteProver, method: str, path: str, body: bytes, deadline: int,
    allowed: tuple[int, ...],
) -> tuple[int, dict]:
    while time.time() < deadline:
        try:
            status, result = await request_json(remote, method, path, body, deadline, allowed)
        except RemoteProverUnavailable:
            pass
        else:
            if status in (401, 403):
                raise RemoteProverUnavailable("GPRU_REMOTE_AUTHORIZATION_UNAVAILABLE")
            if status != 429 and status < 500:
                return status, result
        await asyncio.sleep(min(remote.poll_interval, max(0, deadline - time.time())))
    raise RemoteProverUnavailable("GPRU_REMOTE_TIMEOUT")
