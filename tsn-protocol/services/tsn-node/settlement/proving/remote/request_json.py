"""Sign exact HTTP content and return a bounded Prover result without exposing private payloads."""
import asyncio
import hashlib
import hmac
import json
import re
import time

import httpx

from .contract import MAX_RESPONSE_BYTES, RemoteProver, RemoteProverError, RemoteProverUnavailable


async def request_json(
    remote: RemoteProver, method: str, path: str, body: bytes, deadline: int,
    allowed: tuple[int, ...],
) -> tuple[int, dict]:
    now = time.time()
    remaining = deadline - now
    if remaining <= 0:
        raise RemoteProverUnavailable("GPRU_REMOTE_TIMEOUT")
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}", remote.requester)
        or len(remote.key) != 32 or remote.request_timeout <= 0 or remote.poll_interval <= 0):
        raise RemoteProverError("GPRU_REMOTE_CONFIGURATION_INVALID")
    # Require TLS on every non-loopback origin and disallow intermediary redirects.
    origin = remote.client.base_url
    if (not origin.host or origin.path != "/" or origin.query or origin.userinfo or origin.fragment
        or (origin.scheme != "https" and
            (origin.scheme != "http" or origin.host not in ("localhost", "127.0.0.1", "::1")))):
        raise RemoteProverError("GPRU_REMOTE_ORIGIN_INVALID")
    auth_expires = str(int(now) + 60)
    signing_input = (
        f"TSN_GPRU_JOB_AUTH_V1\n{method}\n{path}\n{remote.requester}\n{auth_expires}\n".encode("ascii")
        + hashlib.sha256(body).digest()
    )
    headers = {
        "accept": "application/json",
        "x-gpru-requester": remote.requester,
        "x-gpru-auth-expires": auth_expires,
        "x-gpru-signature": hmac.digest(remote.key, signing_input, "sha256").hex(),
    }
    if body:
        headers["content-type"] = "application/json"
    limit = min(remaining, remote.request_timeout)
    try:
        async with asyncio.timeout(limit):
            async with remote.client.stream(
                method, path, content=body, headers=headers, timeout=limit, follow_redirects=False,
            ) as response:
                status = response.status_code
                if status not in allowed:
                    return status, {}
                if status in (204, 404, 429):
                    return status, {}
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > MAX_RESPONSE_BYTES:
                        raise RemoteProverError("GPRU_REMOTE_RESPONSE_TOO_LARGE")
    except (TimeoutError, httpx.TransportError):
        raise RemoteProverUnavailable("GPRU_REMOTE_TRANSPORT_FAILED") from None
    try:
        result = json.loads(data)
    except (UnicodeError, ValueError):
        raise RemoteProverError("GPRU_REMOTE_RESPONSE_INVALID") from None
    if not isinstance(result, dict):
        raise RemoteProverError("GPRU_REMOTE_RESPONSE_INVALID")
    return status, result
