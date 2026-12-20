"""Build a detached permit from a fixture's independently authenticated readiness."""
import base64
import hashlib
from datetime import datetime
from app.solana_pubkey import Pubkey
from core.schemas.tcap_deposit_permit import TcapDepositPermit
from server import runtime as server


def signed_permit_attachment(test):
    accounts = test.preflight["depositAccounts"]
    expiry = int(datetime.fromisoformat(test.work["fundingReadiness"]["expiresAt"]).timestamp())
    amount = int(test.preflight["depositAmountBaseUnits"])
    note = bytes.fromhex(test.preflight["fundingNoteCommitment"])
    keys = tuple(accounts[name] for name in (
        "config", "depositor", "source", "assetEntry", "mint", "tokenProgram", "reserveState", "vault", "fundingRootAccount",
    ))
    config, owner, source, asset, mint, token, target, vault, root = keys
    program = Pubkey.from_string(server.TCAP_PROGRAM_ID)
    raw_keys = [bytes(Pubkey.from_string(key)) for key in keys]
    delegate, _ = Pubkey.find_program_address([b"tcap:deposit-delegate:v1", raw_keys[1], raw_keys[2], note], program)
    digest_input = b"trustlink:devnet:tcap-deposit-permit:v1\0" + bytes(program) + b"\0"
    digest_input += b"".join(raw_keys) + bytes(delegate) + amount.to_bytes(8, "little") + note + expiry.to_bytes(8, "little")
    message = f"TrustLink Devnet TCAP deposit permit v1\n{Pubkey(hashlib.sha256(digest_input).digest())}".encode()
    return TcapDepositPermit.model_validate({
        "terms": {"route": "native", "config": config, "owner": owner, "source": source, "assetEntry": asset,
                  "mint": mint, "tokenProgram": token, "target": target, "vault": vault, "fundingRoot": root,
                  "amountBaseUnits": str(amount), "fundingNoteCommitment": note.hex(), "expiresAt": expiry},
        "ownerSignatureB64": base64.b64encode(test.key.sign(message).signature).decode(),
    })
