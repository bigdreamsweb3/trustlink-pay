"""Inspect or requeue one funded settlement after a supported verification repair.

--execute wakes Node and can lead to Cranker submitting settlement. It never
resends the deposit and requires the viewed state version. By default the
utility only reads and reports the current settlement and funding versions.
"""
import argparse
import os
from pathlib import Path

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
RETRY_CONFLICT_CODES = frozenset({
    "STALE_STATE_VERSION",
    "SETTLEMENT_RETRY_NOT_REJECTED",
    "SETTLEMENT_RETRY_REASON_NOT_ALLOWED",
    "SETTLEMENT_RETRY_HAS_EXECUTION_STATE",
    "SETTLEMENT_FUNDING_NOT_CONFIRMED",
    "SETTLEMENT_FUNDING_REFERENCE_MISMATCH",
    "TSN_RECEIVER_LOCAL_STORE_BUSY",
    "TSN_STORE_TRANSACTION_CONFLICT",
})


def retry_conflict_code(response):
    if response.status_code != 409:
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    code = body.get("error") if isinstance(body, dict) else None
    return code if isinstance(code, str) and code in RETRY_CONFLICT_CODES else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-id", required=True)
    parser.add_argument("--expected-version", type=int, help="Settlement version from preview (required with --execute)")
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    if args.execute and args.expected_version is None:
        parser.error("--execute requires --expected-version")
    config = {}
    node = ROOT / "tsn-protocol/services/tsn-node"
    for path in (node / ".env", node / ".env.local"):
        config.update({key: value for key, value in dotenv_values(path).items() if value is not None})
    config.update(os.environ)
    url = str(config.get("TSN_RECEIVER_URL") or "").strip().strip("\"'").rstrip("/")
    key = str(config.get("TSN_RECEIVER_NODE_API_KEY") or "").strip().strip("\"'")
    if not url or not key:
        raise ValueError("Node Receiver URL/credential is not configured")
    with httpx.Client(timeout=30, headers={"x-api-key": key}) as client:
        response = client.get(f"{url}/api/internal/node/work", params={"id": args.work_id})
        if response.status_code != 200:
            raise ValueError(f"Receiver work lookup returned HTTP {response.status_code}")
        work = response.json()["work"]
        version = work.get("stateVersion")
        if (work.get("id") != args.work_id or work.get("kind") != "SETTLEMENT" or work.get("status") != "REJECTED"
                or type(version) is not int or version < 1
                or (args.expected_version is not None and version != args.expected_version)):
            raise ValueError("Settlement is not REJECTED at the expected version")
        reason = str((work.get("verification") or {}).get("reason") or "")
        if not (reason.startswith("GPRU_HIDDEN_HEAD_WITNESS_UNAVAILABLE:")
                or reason == "TCAP settlement asset is unavailable or its reserve binding is invalid"
                or reason == "TCAP_FUNDING_ROOT_CHANGED_BEFORE_SETTLEMENT"
                or reason == "TIP creation transaction version or signature is invalid"
                or reason == "GPRU transaction record is missing its twelve public hidden-head inputs"):
            raise ValueError("Settlement rejection is outside the repaired-verification retry scope")
        funding_id = str((work.get("payload") or {}).get("intentId") or "")
        if not funding_id:
            raise ValueError("Settlement has no funding reference")
        response = client.get(f"{url}/api/internal/node/work", params={"id": funding_id})
        if response.status_code != 200:
            raise ValueError(f"Receiver funding lookup returned HTTP {response.status_code}")
        funding = response.json()["work"]
        if funding.get("kind") != "AUTHORIZED_FUNDING" or funding.get("status") != "CONFIRMED" or not (funding.get("result") or {}).get("signature"):
            raise ValueError("Settlement funding has no confirmed receipt")
        print(f"Settlement: id={work['id']} status={work['status']} stateVersion={work['stateVersion']}")
        print(f"Funding: id={funding['id']} status={funding['status']} stateVersion={funding['stateVersion']}")
        if not args.execute:
            print("Read-only inspection complete; --execute requeues only this settlement")
            return
        response = client.post(f"{url}/api/internal/node/work/retry", json={"id": args.work_id, "expectedVersion": args.expected_version})
        if response.status_code != 200:
            code = retry_conflict_code(response)
            detail = f" ({code})" if code else ""
            raise ValueError(f"Receiver retry returned HTTP {response.status_code}{detail}; inspect status before retrying")
        result = response.json()
        print(f"Settlement requeued: id={result['id']} status={result['status']} stateVersion={result['stateVersion']}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Settlement retry failed: {exc}" if isinstance(exc, ValueError) else f"Settlement retry failed: {type(exc).__name__}")
        raise SystemExit(1)
