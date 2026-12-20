"""The expected Ed25519 and TCAP instructions for the native deposit permit."""
import hashlib
import struct
from app.solana_pubkey import Pubkey
from core.schemas.tcap_deposit_permit import TcapDepositPermitTerms
from .verify_native_deposit_permit import VerifiedNativeDepositPermit


ED25519_PROGRAM = "Ed25519SigVerify111111111111111111111111111"
NATIVE_PERMIT_SELECTOR = hashlib.sha256(b"global:tcap_fund_with_permit_v1").digest()[:8]


def native_permit_instructions(
    program: str, terms: TcapDepositPermitTerms, verified: VerifiedNativeDepositPermit, payer: str,
) -> list[tuple[str, list[str], bytes]]:
    """Build the expected adjacent instructions without constructing a transaction."""
    header = struct.pack("<BBHHHHHHH", 1, 0, 48, 65535, 16, 65535, 112, len(verified.message), 65535)
    approval = header + bytes(Pubkey.from_string(terms.owner)) + verified.owner_signature + verified.message
    accounts = [payer, terms.config, terms.assetEntry, terms.target, terms.source, terms.vault, terms.mint,
                terms.tokenProgram, terms.fundingRoot, verified.delegate,
                "Sysvar1nstructions1111111111111111111111111", "11111111111111111111111111111111"]
    return [(ED25519_PROGRAM, [], approval), (program, accounts, NATIVE_PERMIT_SELECTOR + verified.args)]
