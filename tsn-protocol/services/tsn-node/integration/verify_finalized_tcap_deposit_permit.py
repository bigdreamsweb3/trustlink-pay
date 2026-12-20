"""Exact finalized permit checks for the atomic TCAP funding transaction."""
from __future__ import annotations

import base64
import binascii
import hashlib
from typing import Any, Callable, Protocol
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from app.solana_pubkey import Pubkey

from core.schemas.tcap_deposit_permit import TcapDepositPermit
from settlement.funding.funded_leaf import funded_leaf
from transactions.native.funding.verify_native_deposit_permit import verify_native_deposit_permit


class Dependencies(Protocol):
    TCAP_PROGRAM_ID: str
    TSN_PROGRAM_ID: str
    TINS_PROGRAM_ID: str
    GPRU_PROGRAM_ID: str
    _read_solana_shortvec: Callable[..., Any]
    decode_base58: Callable[..., Any]
    solana_rpc: Callable[..., Any]
    _parse_solana_v1_message: Callable[..., Any]
    _verify_mother_signed_tcap_settlement_message: Callable[..., Any]


async def verify_atomic_permit_transaction(
    node: Dependencies, *, permit: TcapDepositPermit, result: dict[str, Any],
    transition: dict[str, Any], wallet: str, token_mint: str,
) -> dict[str, Any]:
    """Check an exact finalized atomic transaction and return receipt evidence."""
    terms = permit.terms
    verified = verify_native_deposit_permit(node.TCAP_PROGRAM_ID, permit)
    signature = result.get("signature")
    stage = result.get("stage")
    if (not isinstance(signature, str) or not 86 <= len(signature) <= 88
            or stage not in ("TCAP_FUND_AND_TIN_CREDIT_V1_CONFIRMED", "TCAP_FUND_AND_TIN_CREDIT_V1_RECONCILED")
            or result.get("permitDigest") != verified.digest.hex()
            or result.get("authorizationDigest") != transition.get("authorizationDigest")
            or result.get("sequence") != transition.get("tcapRootSequence")
            or terms.owner != wallet or terms.mint != token_mint
            or terms.amountBaseUnits != transition.get("depositAmountBaseUnits")
            or terms.fundingNoteCommitment != transition.get("fundingNoteCommitment")):
        raise ValueError("Finalized atomic permit result does not bind the authorized transition")
    reply = await node.solana_rpc("getTransaction", [signature, {
        "encoding": "base64", "commitment": "finalized", "maxSupportedTransactionVersion": 1,
    }])
    tx = reply.get("result")
    if (not isinstance(tx, dict) or not isinstance(tx.get("meta"), dict)
            or tx["meta"].get("err") is not None or tx.get("version") != 1):
        raise ValueError("Atomic permit transaction is not a successful finalized v1 transaction")
    try:
        transaction = tx["transaction"]
        if not isinstance(transaction, list) or len(transaction) != 2 or transaction[1] != "base64":
            raise ValueError("unexpected transaction encoding")
        raw = base64.b64decode(transaction[0], validate=True)
    except (KeyError, TypeError, ValueError, binascii.Error) as exc:
        raise ValueError("Finalized atomic permit transaction is malformed") from exc
    if (len(raw) < 129 or raw[0] != 0x81 or raw[1] != 2
            or len(raw) != result.get("wireBytes")
            or hashlib.sha256(raw).hexdigest() != result.get("wireSha256")):
        raise ValueError("Finalized atomic permit wire differs from the signed checkpoint")
    message = raw[:-128]
    decoded = node._parse_solana_v1_message(message)
    keys = decoded[3]
    if (decoded[0] != 2 or len(keys) < 2 or str(Pubkey(message[8:40])) != result.get("blockhash")
            or type(tx.get("slot")) is not int or tx["slot"] <= 0):
        raise ValueError("Atomic permit transaction does not match the signed v1 checkpoint")
    try:
        signature_bytes = node.decode_base58(signature)
        if len(signature_bytes) != 64 or signature_bytes != raw[-128:-64]:
            raise ValueError("Finalized atomic permit signature differs from its signed wire")
        for signer_index in range(2):
            start = len(raw) - 128 + signer_index * 64
            VerifyKey(bytes(Pubkey.from_string(keys[signer_index]))).verify(
                message, raw[start:start + 64],
            )
    except (BadSignatureError, ValueError) as exc:
        raise ValueError("Finalized atomic permit transaction signatures are invalid") from exc
    node._verify_mother_signed_tcap_settlement_message(
        message, operator=keys[0], authority=keys[1], transition=transition, deposit_permit=permit.model_dump(),
    )
    leaf = funded_leaf(terms.fundingNoteCommitment, int(transition["tokenId"]), int(terms.amountBaseUnits))
    from settlement.funding.decode_append_events import decode_append_events
    decoded_events = decode_append_events(tx, terms.fundingRoot, node.TCAP_PROGRAM_ID, ignore_other_roots=True)
    if sum(item["leaf"] == leaf for item in decoded_events) != 1:
        raise ValueError("Finalized atomic transaction has no matching funded-note append")
    return {"signature": signature, "slot": int(tx["slot"]), "amountBaseUnits": str(terms.amountBaseUnits),
            "mint": token_mint, "permitDigest": verified.digest.hex(),
            "authorizationDigest": transition["authorizationDigest"],
            "tcapRootSequence": transition["tcapRootSequence"]}
