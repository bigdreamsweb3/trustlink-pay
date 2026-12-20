"""Verify the canonical native TCAP permit and derive its redemption identities."""
from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey
from app.solana_pubkey import Pubkey
from core.schemas.tcap_deposit_permit import TcapDepositPermit
from settlement.witness.field_hex import field_hex


@dataclass(frozen=True)
class VerifiedNativeDepositPermit:
    digest: bytes
    message: bytes
    owner_signature: bytes
    delegate: str
    args: bytes


def verify_native_deposit_permit(program_id: str, permit: TcapDepositPermit) -> VerifiedNativeDepositPermit:
    """Return exact Solana instruction inputs or raise for an invalid approval."""
    terms = permit.terms
    program = Pubkey.from_string(program_id)
    addresses = (terms.config, terms.owner, terms.source, terms.assetEntry, terms.mint, terms.tokenProgram,
                 terms.target, terms.vault, terms.fundingRoot)
    keys = tuple(Pubkey.from_string(address) for address in addresses)
    if tuple(str(key) for key in keys) != addresses:
        raise ValueError("Deposit permit contains a noncanonical address")
    amount = int(terms.amountBaseUnits)
    note = bytes.fromhex(terms.fundingNoteCommitment)
    if not 0 < amount < 1 << 64 or field_hex(terms.fundingNoteCommitment) == 0:
        raise ValueError("Invalid deposit permit amount or commitment")
    owner, source = bytes(keys[1]), bytes(keys[2])
    delegate, _ = Pubkey.find_program_address([b"tcap:deposit-delegate:v1", owner, source, note], program)
    args = amount.to_bytes(8, "little") + note + terms.expiresAt.to_bytes(8, "little")
    digest = hashlib.sha256(b"".join([
        b"trustlink:devnet:tcap-deposit-permit:v1\0", bytes(program), b"\0",
        *(bytes(key) for key in keys), bytes(delegate), args,
    ])).digest()
    message = ("TrustLink Devnet TCAP deposit permit v1\n" + str(Pubkey(digest))).encode("utf-8")
    signature = base64.b64decode(permit.ownerSignatureB64, validate=True)
    if len(signature) != 64 or base64.b64encode(signature).decode("ascii") != permit.ownerSignatureB64:
        raise ValueError("Deposit permit signature encoding is not canonical")
    try:
        VerifyKey(owner).verify(message, signature)
    except BadSignatureError as exc:
        raise ValueError("Invalid deposit permit owner signature") from exc
    return VerifiedNativeDepositPermit(digest, message, signature, str(delegate), args)
