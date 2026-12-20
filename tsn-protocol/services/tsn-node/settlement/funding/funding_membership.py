"""funding_membership implementation; preserve source inputs, encodings and errors."""
from __future__ import annotations
from typing import Any
from settlement.witness.sparse_tree import SparseTree
from settlement.funding.funded_leaf import funded_leaf
from settlement.witness.hex_field import hex_field

def funding_membership(snapshot: dict[str, Any], commitment: str, token_id: int, amount: int) -> dict[str, Any]:
    leaf = funded_leaf(commitment, token_id, amount)
    leaves = snapshot["leaves"]
    if leaf not in leaves:
        raise ValueError("Confirmed deposit has no membership in the selected funding root")
    index = leaves.index(leaf)
    tree = SparseTree(32, dict(enumerate(leaves)))
    if hex_field(tree.root) != snapshot["root"]:
        raise ValueError("Funding membership snapshot root differs")
    return {"fundingRoot": tree.root, "fundingIndex": index, "fundingSiblings": tree.siblings(index)}


def funding_membership_after_deposit(snapshot: dict[str, Any], commitment: str, token_id: int, amount: int) -> dict[str, Any]:
    """Derive the proof path the second instruction will observe after the permit deposit appends."""
    leaves = list(snapshot["leaves"])
    base_tree = SparseTree(32, dict(enumerate(leaves)))
    if hex_field(base_tree.root) != snapshot["root"]:
        raise ValueError("Funding append snapshot differs from its root")
    if len(leaves) >= 1 << 32:
        raise ValueError("TCAP funding root has no remaining leaf capacity")
    leaf = funded_leaf(commitment, token_id, amount)
    if leaves and leaves[-1] == leaf:
        raise ValueError("TCAP deposit permit would repeat the current funded leaf")
    index = len(leaves)
    leaves.append(leaf)
    tree = SparseTree(32, dict(enumerate(leaves)))
    return {"fundingRoot": tree.root, "fundingIndex": index, "fundingSiblings": tree.siblings(index)}
