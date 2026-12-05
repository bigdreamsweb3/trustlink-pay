"""Independently verify debit proof, build the existing execution projection and recheck chain state."""
from settlement.debit.accounts import debit_accounts
from settlement.debit.contract import PUBLIC_FIELDS
from settlement.debit.digest import debit_digest
from settlement.debit.prove import prove_debit
from settlement.debit.read_context import read_debit_context
from settlement.debit.wire import debit_instructions

from .contract import RemoteProverUnavailable


async def verified_debit(node, context: dict, payload: dict, proof: dict, transition: dict, inputs: list[str]) -> dict:
    # The existing verifier needs only the public signals and the enrolled verifier account.
    public = [int(value, 16) for value in inputs]
    statement = dict(zip(PUBLIC_FIELDS[:12], public[:12], strict=True))
    statement.update(zip(PUBLIC_FIELDS[12:], (public[index:index + 2] for index in range(12, 26, 2)), strict=True))
    verified = await prove_debit(statement, context["verifier"], context["verifierBump"], existing_proof=proof)
    digest = debit_digest(context["accounts"], inputs)
    accounts = debit_accounts(node, context["asset"]["assetEntry"], context["accounts"]["authority"], digest)
    execution = {**transition, **accounts, "proof": verified, "authorizationDigest": digest}
    debit_instructions(node, execution)
    current = await read_debit_context(node, payload["tokenMintAddress"], context["slot"])
    if (any(current[name] != context[name] for name in (
            "oldRoot", "rootSequence", "tipRoot", "verifier", "verifierBump", "deploymentCommitment", "accounts",
        )) or not int(transition["validAfterSlot"]) <= current["slot"] <= int(transition["expiresAtSlot"])):
        raise RemoteProverUnavailable("GPRU_REMOTE_DEBIT_CONTEXT_CHANGED")
    return {"verifiedPayload": {"tcapTinDebitTransition": execution}, "verificationType": "TSN_TIN_DEBIT_V1"}
