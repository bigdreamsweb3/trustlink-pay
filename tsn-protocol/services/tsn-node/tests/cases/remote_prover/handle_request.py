"""In-memory HTTP simulation of the authenticated Prover boundary."""
import hashlib
import hmac
import json

import httpx


async def handle_request(self, request: httpx.Request) -> httpx.Response:
    path = request.url.path
    requester = request.headers["x-gpru-requester"]
    expiry = request.headers["x-gpru-auth-expires"]
    raw = await request.aread()
    signed = (
        f"TSN_GPRU_JOB_AUTH_V1\n{request.method}\n{path}\n{requester}\n{expiry}\n".encode("ascii")
        + hashlib.sha256(raw).digest()
    )
    self.assertEqual(requester, "test-node")
    self.assertEqual(request.headers["x-gpru-signature"], hmac.digest(self.key, signed, "sha256").hex())
    self.events.append((request.method, path))
    if self.transport_down:
        return httpx.Response(503)
    if path == "/v1/preparations":
        body = json.loads(raw)
        self.prepared_bodies.append(raw)
        self.view["expiresAt"] = body["expiresAt"]
        self.staged = True
        if self.lose_preparation_response:
            self.lose_preparation_response = False
            raise httpx.ReadTimeout("response lost", request=request)
        return httpx.Response(200, json=self.view)
    if path == f"/v1/preparations/{self.request.job_id}":
        return httpx.Response(200, json=self.view) if self.staged else httpx.Response(404)
    if path == "/v1/jobs":
        body = json.loads(raw)
        self.jobs.append(body)
        self.result = {
            **{key: body[key] for key in (
                "jobId", "workId", "workStateVersion", "expiresAt", "workflow", "circuit",
                "privateInputRef", "memoCommitments", "attempt",
            )},
            "statementPublicInputs": body["publicInputs"],
        }
        remaining = self.failures.get(body["attempt"])
        if remaining:
            self.result.update(status="failed", retryable=remaining[1], code=remaining[0])
        else:
            self.result.update(status="completed", proof=self.proof)
        return httpx.Response(202, json=self.result)
    if path == f"/v1/jobs/{self.request.job_id}":
        return httpx.Response(200, json=self.result) if self.jobs else httpx.Response(404)
    if path == f"/v1/preparations/{self.request.job_id}/publish":
        self.assertEqual(self.events[-2][0], "recheck")
        self.assertEqual(json.loads(raw), {
            "attempt": self.result["attempt"], "privateInputRef": self.view["privateInputRef"],
        })
        return httpx.Response(204)
    self.fail(f"Unexpected request {path}")
