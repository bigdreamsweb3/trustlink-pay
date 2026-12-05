"""Validate private exit fields and produce the SDK's canonical approval bytes."""
from datetime import datetime, timedelta, timezone
import hashlib
import re

from app.solana_pubkey import Pubkey
from settlement.debit.preparation._decimal import _decimal
from settlement.debit.preparation.contract import BABYJUB_SUBORDER, CANONICAL_DOMAIN_DISPLAY
from settlement.debit.preparation.hex_scalar import hex_scalar
from settlement.debit.preparation.uint import uint
from .contract import ASSOCIATED_TOKEN_PROGRAM, MAX_EXECUTION_SLOTS, MAX_TIMESTAMP, TOKEN_PROGRAMS, TinExitApprovalV1


def build_tin_exit_approval_message_v1(approval: TinExitApprovalV1) -> bytes:
    """Return LF-separated ASCII review bytes or raise ValueError for invalid inputs."""
    if not isinstance(approval, dict) or set(approval) != TinExitApprovalV1.__required_keys__:
        raise ValueError("Exit approval has an unsupported field set")
    if not isinstance(approval["senderTin"], str) or not re.fullmatch(r"[0-9]{10}", approval["senderTin"]):
        raise ValueError("Sender TIN must be ten digits")
    token_id = uint(approval["tokenId"], 32, positive=True)
    decimals = uint(approval["tokenDecimals"], 8)
    if decimals > 18:
        raise ValueError("Exit token decimals must be an integer from 0 through 18")
    addresses = (approval["tokenMintAddress"], approval["tokenProgram"], approval["destinationOwner"])
    if any(not isinstance(value, str) or not 32 <= len(value) <= 44 for value in addresses):
        raise ValueError("Exit mint, wallet and token program must use supported canonical addresses")
    mint, token_program, owner = (Pubkey.from_string(value) for value in addresses)
    if (str(mint), str(token_program), str(owner)) != addresses or str(token_program) not in TOKEN_PROGRAMS:
        raise ValueError("Exit mint, wallet and token program must use supported canonical addresses")
    destination, _ = Pubkey.find_program_address(
        [bytes(owner), bytes(token_program), bytes(mint)], Pubkey.from_string(ASSOCIATED_TOKEN_PROGRAM),
    )
    if str(destination) != approval["destinationTokenAccount"]:
        raise ValueError("Exit destination is not the wallet's associated token account")

    for name in ("amountBaseUnits", "balance", "blinding", "ownerSequence", "validAfterSlot", "expiresAtSlot", "expiresAt"):
        if not isinstance(approval[name], str) or len(approval[name]) > 78:
            raise ValueError("Exit approval requires canonical decimal fields")
    amount = _decimal(approval["amountBaseUnits"], 64, positive=True)
    balance = _decimal(approval["balance"], 128, positive=True)
    if balance < amount:
        raise ValueError("Insufficient TIN balance")
    if _decimal(approval["blinding"], 252) >= BABYJUB_SUBORDER:
        raise ValueError("Sender balance blinding is outside its unsigned range")
    _decimal(approval["ownerSequence"], 64, positive=True)
    route_key = approval["routeKeyCommitment"]
    if not isinstance(route_key, str) or not re.fullmatch(r"[0-9a-f]{64}", route_key) or not int(route_key, 16):
        raise ValueError("Sender route key must be nonzero 32-byte lowercase hex")
    hex_scalar(approval["previousMemoCommitment"], nonzero=True)
    hex_scalar(approval["deploymentCommitment"], nonzero=True)
    nonce = approval["nonce"]
    hex_scalar(nonce, nonzero=True)
    start_slot = _decimal(approval["validAfterSlot"], 64)
    end_slot = _decimal(approval["expiresAtSlot"], 64)
    if not 0 <= end_slot - start_slot <= MAX_EXECUTION_SLOTS:
        raise ValueError("Exit approval slot interval is invalid")
    expiry = _decimal(approval["expiresAt"], 64, positive=True)
    if expiry > MAX_TIMESTAMP:
        raise ValueError("Exit expiry is outside its unsigned range")

    opening = "\n".join(("TSN_TIN_EXIT_OPENING_V1", route_key, str(token_id), approval["ownerSequence"],
                         approval["previousMemoCommitment"], approval["balance"], approval["blinding"], nonce))
    opening_digest = hashlib.sha256(opening.encode("ascii")).hexdigest()
    nonce_commitment = hashlib.sha256(f"TSN_TIN_EXIT_NONCE_V1\n{nonce}".encode("ascii")).hexdigest()
    whole, fraction = divmod(amount, 10 ** decimals)
    fractional_digits = str(fraction).zfill(decimals).rstrip("0")
    display_amount = f"{whole}.{fractional_digits}" if fractional_digits else str(whole)
    expires = (datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=expiry)).isoformat(timespec="milliseconds")
    return "\n".join((
        "TSN TIN Public Wallet Payout Approval", "---", "Action: TIN Exit",
        "Purpose: Pay the public wallet and share this sender balance opening with TSN Node",
        f"Sender TIN: {approval['senderTin']}", f"Asset ID: {token_id}", f"Token Mint: {mint}",
        f"Token Program: {token_program}", f"Token Decimals: {decimals}",
        f"Amount: {display_amount}", f"Amount Base Units: {approval['amountBaseUnits']}",
        f"Destination Wallet: {owner}", f"Destination Token Account: {destination}",
        f"Sender Head Sequence: {approval['ownerSequence']}", f"Predecessor Memo Commitment: {approval['previousMemoCommitment']}",
        f"Opening Digest: {opening_digest}", f"Deployment Commitment: {approval['deploymentCommitment']}",
        f"Nonce Commitment: {nonce_commitment}", f"Valid After Slot: {start_slot}", f"Expires At Slot: {end_slot}",
        f"Expires: {expires.removesuffix('+00:00')}Z",
        f"Domain: {CANONICAL_DOMAIN_DISPLAY}",
    )).encode("ascii")
