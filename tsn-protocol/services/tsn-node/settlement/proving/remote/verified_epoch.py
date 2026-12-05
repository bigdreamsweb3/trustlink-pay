"""Check the Groth16 result, enrolled verifier and final epoch before handing off to Receiver."""
from settlement.proving.epoch_prover_contract import INPUTS

from .contract import RemoteProverUnavailable


async def verified_epoch(node, epoch: dict, payload: dict, proof: dict, transition: dict, inputs: list[str]) -> dict:
    statement = {name: int(value, 16) for name, value in zip(INPUTS, inputs, strict=True)}
    verified = await node.prove_epoch(statement, node.solana_rpc, existing_proof=proof)
    current = await node.read_epoch(node.solana_rpc, payload["assetEntry"], payload["reserveState"])
    if current != epoch:
        raise RemoteProverUnavailable("GPRU_REMOTE_EPOCH_CONTEXT_CHANGED")
    value = {**payload, "total": transition["total"], "proof": verified}
    return {"verifiedPayload": {"tcapEpochAccounting": value}, "verificationType": "TSN_TCAP_EPOCH_ACCOUNTING_V1"}
