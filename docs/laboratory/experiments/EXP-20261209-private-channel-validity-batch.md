# EXP-20261209 Private Channel balance validity batch

**Status: EXPERIMENTAL. The isolated TCAP custody route and its GPRU verifier are implemented in source. Private Channels integration, owner recovery, and Devnet execution remain pending.**

## Implemented custody and checkpoint

TCAP governance initializes a route for one channel ID and one registered classic SPL asset. It checks the enabled GPRU verifier and pins its circuit and key commitments. TCAP derives the initial checkpoint from empty 16-level Poseidon4 balance and spent-note maps. Two position bits per level retain the 32-bit address space. The channel starts at sequence zero with zero backing. Its canonical token vault and separate 32-level binary funding tree belong to the channel. [TCAP funding and initialization](../../../tsn-protocol/programs/tcap/programs/tcap/src/instructions/private_channel_funding.rs) · [GPRU verifier](../../../tsn-protocol/programs/gpru/src/channel_checkpoint.rs)

A wallet-signed `fund_private_channel_v1` transfers the accepted mint into the channel vault, checks both token balance changes, credits its backing, and appends an exact asset/amount-bound funded leaf in one instruction. The event gives the leaf, index, root, and count needed to reconstruct funding membership. Unsolicited token transfers increase vault surplus only. TCAP authenticates the exact positive root/count pair from the current or retained channel funding history at checkpoint time.

One Groth16 relation verifies two ordered action slots under the same channel scope and asset. A slot can consume a funded note and issue the matching private balance, transfer between two private balances, prove an owner-authorized burn, or remain idle. The circuit requires at least one active slot and permits at most one burn. Its eleven public inputs bind the scope, asset, predecessor and successor roots, first sequence, publication digest, funding root/count and any withdrawal amount and destination. [Checkpoint circuit](../../../tsn-protocol/programs/gpru/research/private_channel_batch_v1/checkpoint.circom)

For an occupied position, the predecessor Merkle path authenticates the key, balance, and nonce. The proof reuses the validity and ranges established from empty genesis through the accepted checkpoints. First insertion proves an empty predecessor slot and validates the new key. Each update checks the successor balance and nonce bounds. The old and new paths share the ordered siblings and position bits so the update changes only the selected leaf. [Map and balance constraints](../../../tsn-protocol/programs/gpru/research/private_channel_batch_v1/checkpoint_operations.circom)

`publish_private_channel_memos_v1` reads the ordered intent fields and four opaque 128-byte Memo records from its instruction data. TCAP recomputes the digest and records it with the sequence in a temporary account scoped to the channel and publisher. `apply_private_channel_checkpoint_v1` invokes the pinned GPRU verifier against that digest, the current head, and the actual payout account when supplied. On success TCAP closes the publication account and advances the sequence by two. If the proof contains a burn and withdrawals are enabled for the asset, the same transaction transfers the exact proven amount from the channel vault to the bound token account and reduces backing. The current head and sequence checks prevent reapplying the checkpoint. [TCAP publication and payout](../../../tsn-protocol/programs/tcap/programs/tcap/src/instructions/private_channel_checkpoint.rs)

## Integration design

The Private Channels integration would move representative balances for one accepted mint per route. USDC and USDT require distinct asset bindings and issuance. The proposed TIP enrollment binds a channel-scoped spending key derived from the owner's local recovery material. The SDK can derive a funding commitment and leaf from an already authorized recipient key and position, exact amount, ordered Memo pair and protected randomness. Channel key enrollment, encryption and history recovery still need an implementation. [SDK pilot contract](../../../tsn-protocol/sdks/tsn-sdk/README.md#private-channel-pilot) · [Current seed handling](../../../tsn-protocol/sdks/tsn-sdk/src/tin-private-controller.ts)

The stock Private Channels engine can screen signed transaction packets, deduplicate them, schedule and execute admitted transactions provisionally, and expose indexed receipts. Its receipts report execution observed by the channel operator. The live adapter still needs to connect the exact executed packets in reported order to the owner-approved actions and Memo records consumed by the TCAP checkpoint. [Stock admission](https://github.com/solana-foundation/solana-private-channels/blob/d1953d05e9481d129dd36c5b488a2695e824aefd/core/src/rpc/send_transaction_impl.rs#L28-L115) · [Stock block reads](https://github.com/solana-foundation/solana-private-channels/blob/d1953d05e9481d129dd36c5b488a2695e824aefd/core/src/rpc/get_block_impl.rs#L49-L102)

The lab's `readChannelBlockReceipts` reads one block through `getBlock` and checks it against a caller-supplied predecessor and preauthorized legacy or lookup-free v0 wires. It checks that each expected packet appears byte for byte with a successful execution record, then returns its signature and transaction index in the block's reported order. The caller supplies the pinned operator RPC and authorizes the original wires. The projection provides operator observations for the adapter. Independent execution, custody, and finalized TCAP acceptance need separate evidence. [Read-only receipt projector](../../../scripts/private-channels-lab/channel-receipts.mjs)

Owners need authenticated commitment updates and recovery ciphertexts during operator outages. An independent exit protocol needs a checkpoint freeze and a shared one-time spend domain with normal settlement. The upstream escrow checks its operator's request and a one-time nonce. The TCAP route's payout authority comes from the verified burn under its current checkpoint. [Stock escrow trust model](https://github.com/solana-foundation/solana-private-channels/blob/d1953d05e9481d129dd36c5b488a2695e824aefd/docs/ESCROW_PROGRAM.md#L514-L554)

## Relationship to the current credit epoch

Each accepted native credit advances the authenticated balance and nullifier root and appends its blinded amount commitment and nullifier to a separate per-asset credit digest. The credit-epoch proof opens the complete ordered transcript of 2–64 credits and verifies their aggregate total. TCAP then moves the verified total, net of any payouts already charged to pending backing, from pending to settled liabilities. This avoids an exact public liability change for each individual credit. The epoch's asset, count and aggregate total are public. [Native credit and epoch ABI](../credit-abi.md#complete-aggregate-accounting)

The channel's backing counter tracks funded tokens less executed payouts. Issuance and transfers change the hidden state without public liability reclassification. The proof enforces conservation across the unissued deposits and private balances, and a burn lowers backing only when TCAP pays it. The channel has no activity in the native credit epoch. Public observers can see deposits, payout amounts and destinations, receipt commitments, Memo bytes, root changes, and timing. Public-observer unlinkability remains unverified.

## Integrated checkpoint verification

### Binary-tree baseline

The original checkpoint used two private maps with 32 binary levels. It compiled with 127,643 nonlinear constraints and eleven public inputs. The fixture runner checked five valid witnesses against the R1CS and rejected 15 invalid witnesses. Separate development Groth16 proofs verified for the deposit, transfer, and withdrawal fixtures. Four changes to the public statement failed verification, covering Memo bytes, receipt order, payout destination, and payout amount. Host proof generation took approximately 29–35 seconds per standalone proof after witness and key generation.

The unsigned transaction tests exercised route isolation, binding the Memo publication to the checkpoint, Solana packet size, and verifying-key enrollment. Both program build-only commands produced sBPF v3 artifacts. The [dated validation record](../../references/TSN-OPERATOR-GUIDE-20261105.md#tcap-private-channel-checkpoint-december-9-2026) records the command results and remaining execution checks.

### Four-way checkpoint

The revised checkpoint compiled with 92,241 nonlinear constraints and eleven public inputs. That is 27.7% fewer nonlinear constraints than the binary-tree baseline. Six valid witnesses passed the R1CS check and 21 invalid witnesses were rejected. Fresh development proofs for deposit, transfer, and withdrawal all verified, and four altered public statements failed. The TCAP build-only wrapper and seven combined receipt and wire tests passed. [Checkpoint fixture runner](../../../tsn-protocol/programs/gpru/research/private_channel_batch_v1/tools/check-checkpoint.mjs) · [Four-way validation record](../../references/TSN-OPERATOR-GUIDE-20261105.md#tcap-four-way-private-checkpoint-december-9-2026)

In one matched transfer run on the development host, witness generation went from 3.69 to 2.49 seconds and proof generation from 31.43 to 25.33 seconds. Combined time went from 35.12 to 27.82 seconds, a 20.8% reduction for that sample. Both proofs verified. The development proving key grew from 78,671,373 to 109,268,041 bytes. The ordinary fixture run measured 29.09, 36.88, and 31.82 seconds for proving deposit, transfer, and withdrawal, respectively. These timings cover local proof work. Channel service latency and production throughput remain unmeasured.

## Historical proof-of-concept statements

The two-transfer validity statement checks independent owner signatures, conservation, depth-four Merkle paths, sender nonces and exact ordered Memo commitments. The custody statement adds a funded mint at the start and an owner-authorized burn at the end. The funded note commits to the recipient key and exact amount. The circuit verifies membership under the supplied TCAP-format root and requires the leaf index to be within the supplied count. A spend marker prevents repeat issuance under the same evolving head. The burn binds its amount, destination and Memo to a public claim. [Research package](../../../tsn-protocol/programs/gpru/research/private_channel_batch_v1/README.md)

## Historical offline verification

Node 22.14.0, Circom 2.1.9 with `--O2`, and SnarkJS 0.7.6 produced a 23,285-constraint circuit. The valid witness passed the R1CS check. Alice sent 30 synthetic units to Bob, then Bob sent 18 to Carol. Balances changed from 100, 0, and 5 to 70, 12, and 23. The witness tests rejected 12 altered cases covering arithmetic, ownership, replay, Memo bytes, stale state, asset and channel scope, and invalid public keys. The public receipt helper also rejected missing records and Memos.

The two-transfer development proof accepted the six public fields and rejected digests recomputed from altered Memo bytes and reordered public receipts. The custody circuit compiled to 53,273 constraints and 14 public inputs. In the custody fixture all three balances started at zero. The first account received 100 synthetic units from a funded note, transferred 30 to the second, and the second transferred 18 to the third. The third burned 11, leaving balances of 70, 12, and 7.

The custody verifier accepted the development proof and rejected seven changes to its public statement covering the funding root and count, payout amount, claim, destination, Memo, and receipt order. The witness checker rejected 11 invalid cases, including a repeated mint starting from the valid successor head, wrong funded amount or recipient, wrong asset, stale intermediate state, and a changed exit signature, destination, or Memo. From the research package, the combined run exited successfully using the existing local prepared file and a fresh development key per statement.

```powershell
$tsnCustodyPtau = (Resolve-Path -LiteralPath '../local-builds/credit/hidden_head_v1/dev/pot_final.ptau').Path
node tools/check.mjs --ptau "$tsnCustodyPtau"
```

## Devnet acceptance

Devnet acceptance requires matching program artifacts, an enrolled verifying key for the four-way circuit, and a fresh channel ID so TCAP derives the matching empty checkpoint. The tests must exercise wallet funding, Memo publication, proof acceptance, and the exact payout. Compare finalized checkpoint, vault, and destination state, including rejection of an altered Memo, root/count pair, destination, or stale sequence. The [operator runbook](../../RUN-YOUR-OWN-TSN.md#private-channel-checkpoint-development) records the setup.
