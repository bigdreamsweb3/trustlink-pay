"""Exact JSON fields for a detached native TCAP deposit permit."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator


SolanaAddress = Annotated[str, Field(strict=True, pattern=r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")]


class TcapDepositPermitTerms(BaseModel):
    model_config = ConfigDict(extra="forbid")
    route: Literal["native"]
    owner: SolanaAddress
    source: SolanaAddress
    config: SolanaAddress
    assetEntry: SolanaAddress
    mint: SolanaAddress
    tokenProgram: SolanaAddress
    target: SolanaAddress
    vault: SolanaAddress
    fundingRoot: SolanaAddress
    amountBaseUnits: str = Field(..., strict=True, pattern=r"^[1-9][0-9]{0,19}$")
    fundingNoteCommitment: str = Field(..., strict=True, pattern=r"^[0-9a-f]{64}$")

    @field_validator('owner', 'source', 'config', 'assetEntry', 'mint', 'tokenProgram', 'target', 'vault', 'fundingRoot')
    @classmethod
    def canonical_solana_address(cls, value: str) -> str:
        from app.solana_pubkey import Pubkey
        anchor = Pubkey.from_string(value)
        if str(anchor) != value or bytes(anchor) == bytes(32):
            raise ValueError('Deposit permit contains a noncanonical Solana address')
        return value

    @field_validator('amountBaseUnits', 'fundingNoteCommitment')
    @classmethod
    def canonical_field(cls, value: str) -> str:
        if int(value, 16) == 0 or (len(value) == 64 and int(value, 16) >= 21888242871839275222246405745257275088548364400416034343698204186575808495617):
            raise ValueError('Deposit permit field is out of range')
        return value

    expiresAt: int = Field(..., strict=True, gt=0, le=9_007_199_254_740_991)


class TcapDepositPermit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    terms: TcapDepositPermitTerms
    ownerSignatureB64: str = Field(..., repr=False, strict=True, pattern=r"^[A-Za-z0-9+/]{86}==$")
