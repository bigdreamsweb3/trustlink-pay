"""Verify credit authorization, chain context and the complete public Memo before approving a job."""
import hashlib
import re

from app.solana_pubkey import Pubkey
from security.cryptography.poseidon_v1 import poseidon_v1
from settlement.witness.hex_field import hex_field

from .contract import FIELD, RemoteProverError


async def credit_statement(node, facts: dict, nullifier: str, funding_root: dict, transition: dict, inputs: list[str]) -> None:
    expected = {key: facts[key] for key in (
        "commitmentRoot", "previousTcapRoot", "tokenId", "accountingEpoch",
        "tcapConfig", "assetEntry", "reserveState", "fundingRootAccount",
    )}
    expected.update({
        "tcapRootSequence": str(int(facts["rootSequence"]) + 1), "nullifier": nullifier,
        "memoCommitmentField": inputs[2], "actionCommitment": inputs[3],
    })
    if (any(value != transition.get(key) or type(value) is not type(transition[key])
            for key, value in expected.items())
        or inputs[0] != facts["previousTcapRoot"] or inputs[4] != nullifier
        or inputs[5] != facts["tipRoot"] or not int(inputs[1], 16) or inputs[1] == inputs[0]
        or set(transition) != set(expected) | {
            "amountCommitment", "authorizationDigest", "validAfterSlot", "expiresAtSlot",
            "memoBodyPayload", "memoPayload", "memoLedgerSlots", "memoCommitment", "memoDocument",
            "recordEphemeralPublicKey", "dna",
        }):
        raise RemoteProverError("GPRU_REMOTE_CREDIT_CONTEXT_MISMATCH")
    # During recovery, the previously prepared funding root may sit in the retained window.
    node.select_funding_root(funding_root, inputs[12])
    amount = transition["amountCommitment"]
    valid_after = transition["validAfterSlot"]
    expires = transition["expiresAtSlot"]
    if (not isinstance(amount, str) or not re.fullmatch(r"[0-9a-f]{64}", amount)
        or not 0 < int(amount, 16) < FIELD
        or any(not isinstance(slot, str) or not re.fullmatch(r"[1-9][0-9]{0,19}", slot)
               or int(slot) >= 2**64 for slot in (valid_after, expires))
        or not int(valid_after) <= int(facts["slot"]) <= int(expires)
        or int(expires) - int(valid_after) != facts["ttlSlots"]):
        raise RemoteProverError("GPRU_REMOTE_CREDIT_AUTHORIZATION_INVALID")
    digest = hashlib.sha256(b"".join((
        b"TSN_GPRU_TCAP_CREDIT_PRIVATE_V2\0", bytes(Pubkey.from_string(facts["commitmentRoot"])),
        bytes.fromhex(facts["previousTcapRoot"]), int(expected["tcapRootSequence"]).to_bytes(8, "little"),
        int(valid_after).to_bytes(8, "little"), int(expires).to_bytes(8, "little"),
        bytes.fromhex(amount), facts["tokenId"].to_bytes(4, "little"), bytes.fromhex(nullifier),
        bytes.fromhex(inputs[12]), bytes(Pubkey.from_string(facts["accountingEpoch"])),
        bytes(Pubkey.from_string(facts["fundingRootAccount"])),
    ))).digest()
    authorization = int.from_bytes(digest, "big") % FIELD
    if (transition["authorizationDigest"] != digest.hex() or authorization == 0
        or inputs[3] != hex_field(poseidon_v1([1, facts["tokenId"], int(amount, 16), authorization, int(nullifier, 16)]))):
        raise RemoteProverError("GPRU_REMOTE_CREDIT_AUTHORIZATION_MISMATCH")
    node.validate_transaction_record_v1({**transition, "proof": {"publicInputs": inputs}})
    node._assert_tcap_credit_transport_capacity(transition["memoPayload"])
