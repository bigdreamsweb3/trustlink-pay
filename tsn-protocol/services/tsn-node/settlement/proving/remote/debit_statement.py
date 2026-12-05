"""Verify signed debit commitments and both proof-bound owner Memos before proving."""
from settlement.debit.preparation.commitments import commitments
from settlement.debit.preparation.verify_approval import verify_approval
from settlement.debit.validate_debit_memos import validate_debit_memos
from settlement.witness.hex_field import hex_field

from .contract import RemoteProverError


async def debit_statement(facts: dict, transition: dict, inputs: list[str]) -> None:
    bound = commitments(
        sender_route=facts["senderRoute"], recipient_route=facts["recipientRoute"],
        token_id=facts["tokenId"], amount=int(facts["amountBaseUnits"]), nonce=int(facts["nonce"]),
        amount_blinding=int(facts["amountBlinding"]), deployment=int(facts["deploymentCommitment"], 16),
        valid_after_slot=int(facts["validAfterSlot"]), expires_at_slot=int(facts["expiresAtSlot"]),
    )
    verify_approval(facts["approval"], facts["senderRoute"]["ownerPubkeyHash"], bound["authorizationCommitment"])
    fields = ("amountCommitment", "authorizationCommitment", "actionCommitment", "nullifier")
    expected = {
        **{key: facts[key] for key in ("deploymentCommitment", "tokenId", "validAfterSlot", "expiresAtSlot")},
        **{key: hex_field(bound[key]) for key in fields},
        "previousTcapRoot": facts["oldRoot"], "tcapRootSequence": str(facts["rootSequence"] + 1),
        "newTcapRoot": inputs[1],
    }
    if (
        set(transition) != set(expected) | {"memoPayloads"}
        or any(transition[key] != value or type(transition[key]) is not type(value)
               for key, value in expected.items())
        or not int(inputs[1], 16) or inputs[1] == inputs[0]
        or inputs[:12] != [
            facts["oldRoot"], inputs[1], facts["tipRoot"], hex_field(facts["rootSequence"]),
            facts["deploymentCommitment"], hex_field(facts["tokenId"]), hex_field(int(facts["validAfterSlot"])),
            hex_field(int(facts["expiresAtSlot"])), *(expected[name] for name in fields),
        ]
        or not int(facts["validAfterSlot"]) <= facts["currentSlot"] <= int(facts["expiresAtSlot"])
    ):
        raise RemoteProverError("GPRU_REMOTE_DEBIT_STATEMENT_MISMATCH")
    validate_debit_memos(transition["memoPayloads"], inputs)
