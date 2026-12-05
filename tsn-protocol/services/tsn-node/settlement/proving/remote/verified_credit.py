"""Verify exact proof bytes and chain context before a credit candidate can be published."""
from private_credit_coordination import PrivateCreditWait
from settlement.proving.hidden_head_contract import PUBLIC_SIGNALS

from .contract import FIELD


async def verified_credit(node, tip: str, verifier: bytes, bump: int, proof: dict, transition: dict, inputs: list[str]) -> dict:
    statement = {name: int(value, 16) for name, value in zip(PUBLIC_SIGNALS, inputs, strict=True)}
    statement.update({
        "assetId": transition["tokenId"],
        "amountCommitment": int(transition["amountCommitment"], 16),
        "authorizationCommitment": int(transition["authorizationDigest"], 16) % FIELD,
    })
    verified = await node.prove_hidden_head_credit(statement, verifier, bump, existing_proof=proof)
    result = {**transition, "proof": verified}
    node._validate_tcap_credit_digest(result)
    await node._assert_tcap_gpru_credit_program_preconditions(result)
    if await node._read_gpru_proof_accounts() != (tip, verifier, bump):
        raise PrivateCreditWait("GPRU_PROOF_CONTEXT_CHANGED_DURING_PROVING")
    return result
