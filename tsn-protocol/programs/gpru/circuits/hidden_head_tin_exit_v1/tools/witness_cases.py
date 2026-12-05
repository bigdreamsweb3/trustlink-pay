"""Synthetic TIN exit circuit cases using the canonical Node witness primitives."""
import copy
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[5] / "services" / "tsn-node"))

from security.cryptography._babyjub_mul import _babyjub_mul
from security.cryptography.gpru_contract import BABYJUB_BASE8, BABYJUB_FIELD, BABYJUB_SUBORDER
from security.cryptography.poseidon_v1 import poseidon_v1
from settlement.debit.preparation.balance_point import balance_point
from settlement.debit.preparation.state_trees import state_trees
from settlement.debit.witness_strings import witness_strings
from settlement.witness._portfolio import _portfolio
from settlement.witness.hex_field import hex_field
from settlement.witness.sparse_tree import SparseTree


NULLIFIER_DOMAIN = int.from_bytes(b"TSN_GPRU_TIN_EXIT_NULLIFIER_V1", "big")
AMOUNT_DOMAIN = int.from_bytes(b"TSN_TIN_EXIT_AMOUNT_V1", "big")
CONTEXT_DOMAIN = int.from_bytes(b"TSN_TIN_EXIT_CONTEXT_V1", "big")
APPROVAL_DOMAIN = int.from_bytes(b"TSN_TIN_EXIT_APPROVAL_V1", "big")
ROUTE_KEY = 407
ASSET = 1
SCAN_PUBLIC = _babyjub_mul(BABYJUB_BASE8, 3)


def point_record(point):
    return {"x": str(point[0]), "y": str(point[1])}


def exit_witness(state, *, balance, blinding, amount, nonce, root_sequence=12):
    lookup, policy = 409, 419
    routes = SparseTree(32, {0: 503, 1: poseidon_v1([lookup, ROUTE_KEY, *SCAN_PUBLIC, policy])})
    prior = state["heads"][hex_field(ROUTE_KEY)]
    prior_portfolio = _portfolio(prior["portfolio"])
    heads, spent, _ = state_trees(state)

    deployment, valid_after, expires_at, destination, amount_blind = 421, 10, 200, 431, 439
    nullifier = poseidon_v1([NULLIFIER_DOMAIN, ROUTE_KEY, nonce])
    amount_commitment = poseidon_v1([AMOUNT_DOMAIN, ASSET, amount, amount_blind, nullifier])
    context = poseidon_v1([CONTEXT_DOMAIN, deployment, ASSET, valid_after, expires_at])
    nonce_context = poseidon_v1([context, nonce])
    approval = poseidon_v1([APPROVAL_DOMAIN, ROUTE_KEY, destination, amount_commitment, nonce_context])
    action = poseidon_v1([3, ASSET, amount_commitment, approval, nullifier])

    delta, ephemeral_scalar = 37, 47
    blind_carry, next_blind = divmod(blinding + delta, BABYJUB_SUBORDER)
    ephemeral = _babyjub_mul(BABYJUB_BASE8, ephemeral_scalar)
    shared = _babyjub_mul(SCAN_PUBLIC, ephemeral_scalar)
    shared_carry, shared_reduction = divmod(shared[0], BABYJUB_SUBORDER)
    encrypted_carry, encrypted_delta = divmod(delta + shared_reduction, BABYJUB_SUBORDER)

    next_balance = (balance - amount) % BABYJUB_FIELD
    # A wrapped overspend satisfies the field subtraction. Use the same low
    # bits as Num2Bits(128) for its point, with the field value in the witness.
    next_point = balance_point(next_balance % (1 << 128), next_blind)
    memo = 701 + root_sequence
    next_portfolio = {**prior["portfolio"], str(ASSET): point_record(next_point)}
    successor = copy.deepcopy(state)
    successor["heads"][hex_field(ROUTE_KEY)] = {
        "sequence": str(int(prior["sequence"]) + 1),
        "memoCommitment": hex_field(memo),
        "actionCommitment": hex_field(action),
        "portfolio": next_portfolio,
    }
    # Leave an already-occupied leaf in the predecessor tree for the replay case.
    if hex_field(nullifier) not in successor["nullifiers"]:
        successor["nullifiers"].append(hex_field(nullifier))
    next_heads, next_spent, _ = state_trees(successor)
    spend_key = poseidon_v1([nullifier])
    prior_point = prior["portfolio"][str(ASSET)]

    witness = {
        "oldGlobalRoot": poseidon_v1([heads.root, spent.root]),
        "newGlobalRoot": poseidon_v1([next_heads.root, next_spent.root]),
        "tipRouteRoot": routes.root,
        "rootSequence": root_sequence,
        "deploymentCommitment": deployment,
        "assetId": ASSET,
        "validAfterSlot": valid_after,
        "expiresAtSlot": expires_at,
        "publicAmount": amount,
        "destinationCommitment": destination,
        "amountCommitment": amount_commitment,
        "authorizationCommitment": approval,
        "actionCommitment": action,
        "nullifier": nullifier,
        "memoCommitment": memo,
        "successorPortfolioRoot": _portfolio(next_portfolio).root,
        "successorBalanceX": next_point[0],
        "successorBalanceY": next_point[1],
        "encryptedBlindingDelta": encrypted_delta,
        "deltaEphemeralPublicX": ephemeral[0],
        "deltaEphemeralPublicY": ephemeral[1],
        "amountBlinding": amount_blind,
        "nonce": nonce,
        "lookup": lookup,
        "routeKey": ROUTE_KEY,
        "policy": policy,
        "scanX": SCAN_PUBLIC[0],
        "scanY": SCAN_PUBLIC[1],
        "routeIndex": 1,
        "routeSiblings": routes.siblings(1),
        "sequence": int(prior["sequence"]),
        "priorMemo": int(prior["memoCommitment"], 16),
        "priorAction": int(prior["actionCommitment"], 16),
        "priorPortfolio": prior_portfolio.root,
        "firstToken": 0,
        "portfolioSiblings": prior_portfolio.siblings(ASSET),
        "priorBalanceX": int(prior_point["x"]),
        "priorBalanceY": int(prior_point["y"]),
        "oldBalance": balance,
        "oldBlinding": blinding,
        "newBalance": next_balance,
        "newBlinding": next_blind,
        "blindingDelta": delta,
        "blindingCarry": blind_carry,
        "deltaEphemeralScalar": ephemeral_scalar,
        "sharedXReduction": shared_reduction,
        "sharedXCarry": shared_carry,
        "encryptedDeltaCarry": encrypted_carry,
        "accountSiblings": heads.siblings(ROUTE_KEY % (1 << 128)),
        "nullifierSiblings": spent.siblings(spend_key % (1 << 128)),
    }
    return witness, successor


def circuit_cases():
    state = {
        "version": 1,
        "heads": {hex_field(ROUTE_KEY): {
            "sequence": "2", "memoCommitment": hex_field(101), "actionCommitment": hex_field(201),
            "portfolio": {"1": point_record(balance_point(100, 17)), "7": point_record(balance_point(9, 31))},
        }},
        "nullifiers": [hex_field(607)],
    }
    partial, successor = exit_witness(state, balance=100, blinding=17, amount=30, nonce=811)
    full, _ = exit_witness(state, balance=100, blinding=17, amount=100, nonce=811)
    overspend, _ = exit_witness(state, balance=100, blinding=17, amount=101, nonce=811)
    followup = {"balance": 70, "blinding": 54, "amount": 30, "root_sequence": 13}
    fresh, _ = exit_witness(successor, **followup, nonce=812)
    replay, _ = exit_witness(successor, **followup, nonce=811)
    assert fresh["oldGlobalRoot"] == replay["oldGlobalRoot"] == partial["newGlobalRoot"]
    assert replay["nullifier"] == partial["nullifier"] != fresh["nullifier"]
    return {
        "positive": {"partial-exit": partial, "full-exit": full, "fresh-nonce-after-exit": fresh},
        "negative": {
            "changed-amount": {**partial, "publicAmount": partial["publicAmount"] + 1},
            "changed-destination": {**partial, "destinationCommitment": partial["destinationCommitment"] + 1},
            "wrapped-overspend": overspend,
            "already-spent-nullifier": replay,
        },
    }


if __name__ == "__main__":
    print(json.dumps(witness_strings(circuit_cases()), separators=(",", ":")))
