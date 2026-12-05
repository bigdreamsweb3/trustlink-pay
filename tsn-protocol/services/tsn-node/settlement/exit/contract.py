"""Private fields and time limits for an owner-approved TIN exit."""
from typing import TypedDict

MAX_APPROVAL_SECONDS = 240
MAX_EXECUTION_SLOTS = 2000
MAX_TIMESTAMP = 253402300799
ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
TOKEN_PROGRAMS = frozenset((
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
))


class TinExitContextV1(TypedDict):
    senderTin: str
    routeKeyCommitment: str
    tokenId: int
    tokenMintAddress: str
    tokenProgram: str
    tokenDecimals: int
    ownerSequence: str
    previousMemoCommitment: str
    deploymentCommitment: str


class TinExitApprovalV1(TinExitContextV1):
    amountBaseUnits: str
    destinationOwner: str
    destinationTokenAccount: str
    balance: str
    blinding: str
    nonce: str
    validAfterSlot: str
    expiresAtSlot: str
    expiresAt: str
