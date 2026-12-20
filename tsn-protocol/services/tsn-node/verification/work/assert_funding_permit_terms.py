"""Bind the detached deposit permit to the original signed payment and live accounts."""
from datetime import datetime, timezone
from typing import Any
from core.schemas.tcap_deposit_permit import TcapDepositPermit
from transactions.native.funding.verify_native_deposit_permit import verify_native_deposit_permit


def assert_funding_permit_terms(
    program_id: str,
    permit: TcapDepositPermit,
    accounts: dict[str, str],
    amount_base_units: int,
    funding_note_commitment: str,
    authorization_expires_at: datetime,
) -> None:
    """Check the one-time permit against independently resolved payment terms."""
    terms = permit.terms
    expected = {
        "route": "native", "owner": accounts["depositor"], "source": accounts["source"],
        "config": accounts["config"], "assetEntry": accounts["assetEntry"], "mint": accounts["mint"],
        "tokenProgram": accounts["tokenProgram"], "target": accounts["reserveState"], "vault": accounts["vault"],
        "fundingRoot": accounts["fundingRootAccount"], "amountBaseUnits": str(amount_base_units),
        "fundingNoteCommitment": funding_note_commitment,
    }
    actual = terms.model_dump(exclude={"expiresAt"})
    if actual != expected:
        raise ValueError("Deposit permit differs from the signed payment or governed deposit accounts")
    now = int(datetime.now(timezone.utc).timestamp())
    authorization_expiry = int(authorization_expires_at.timestamp())
    if terms.expiresAt <= now or terms.expiresAt > authorization_expiry:
        raise ValueError("Deposit permit expiry is invalid for the signed payment")
    verify_native_deposit_permit(program_id, permit)
