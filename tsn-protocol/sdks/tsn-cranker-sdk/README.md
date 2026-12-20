# TSN Cranker SDK

The Cranker SDK provides helper tools for Cranker operators.

## What Is This?

It wraps common operator actions such as registration, setup, vault funding, and epoch work.

## Why It Exists

Cranker operation should be repeatable.

Operators should not manually rebuild every TSN instruction or guess which PDA is required.

## Responsibilities

- Provide operator CLI helpers.
- Derive Cranker and TSN PDAs.
- Submit setup transactions.
- Support epoch treasury and opaque-slot settlement workflows.
- Share common code with the reference daemon.

## Sponsored TCAP deposits

`prepareSponsoredTcapDeposit(connection, terms, ownerSignature, cranker)` validates the owner's detached approval and reads the permit's finalized redemption account. A matching receipt returns `ALREADY_REDEEMED` with its address and slot. A receipt for different terms rejects the request.

For an unredeemed permit, the helper fetches a confirmed blockhash, signs with the Cranker as the fee payer, and returns `SIGNED` with the exact wire bytes, base58 transaction signature, and blockhash context. The caller owns durable submission and reconciliation. The token account needs the approved TCAP delegate and sufficient allowance before redemption.

## Development

```bash
npm --prefix tsn-cranker-sdk install
npm --prefix tsn-cranker-sdk run build
```

## Related Docs

- `docs/CRANKER.md`
- `docs/EPOCH-SETTLEMENT.md`
