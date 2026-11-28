"""Canonical private preparation constants and cryptographic scalar pins."""
from security.cryptography.gpru_contract import BABYJUB_SUBORDER
import hashlib

MAX_U64 = (1 << 64) - 1
MAX_BALANCE = (1 << 128) - 1
ACTION_KIND = 4
VALUE_DOMAIN = int.from_bytes(b"TSN_TIN_DEBIT_VALUE_V1", "big")
NULLIFIER_DOMAIN = int.from_bytes(b"TSN_TIN_DEBIT_NULLIFIER_V1", "big")
AUTH_DOMAIN = int.from_bytes(b"TSN_TIN_DEBIT_AUTH_V1", "big")
CONTEXT_DOMAIN = int.from_bytes(b"TSN_TIN_DEBIT_CONTEXT_V1", "big")
CANONICAL_DOMAIN_DISPLAY = "..." + hashlib.sha256(b"trustlink-pay:tsn:canonical-signing:v1").hexdigest()[-8:]
PUBLIC_FIELDS = (
    "oldGlobalRoot", "newGlobalRoot", "tipRouteRoot", "rootSequence",
    "deploymentCommitment", "assetId", "validAfterSlot", "expiresAtSlot",
    "amountCommitment", "authorizationCommitment", "actionCommitment", "nullifier",
    "memoCommitments", "successorPortfolioRoots", "successorBalanceX", "successorBalanceY",
    "encryptedBlindingDeltas", "deltaEphemeralPublicX", "deltaEphemeralPublicY",
)
RESERVE_CATEGORIES = (
    "pendingLiabilities", "settledConfidentialLiabilities",
    "authorizedWithdrawalLiabilities", "reservedRefundLiabilities", "transferPending",
)
OPENING_FIELDS = (
    "leg", "authorizationCommitment",
    "routeKeyCommitment", "tokenId", "sequence", "previousMemoCommitment", "balance", "blinding",
)
OPENING_TAG = {"version": 1, "recordType": "tsn-gpru-tin-debit-opening-v1"}
