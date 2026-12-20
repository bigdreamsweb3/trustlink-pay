# Private channel validity batches

**Status: EXPERIMENTAL.** The checkpoint circuit, verifier, and isolated TCAP custody instructions are implemented in source. Upstream Private Channels execution, TIP enrollment, owner encryption and recovery, and Devnet execution remain pending.

## TCAP checkpoint

`checkpoint.circom` verifies two ordered slots in one relation. A slot can mint from a funded note, transfer privately, burn for a public payout, or stay idle. At least one slot acts and at most one slot burns. The private balance and spent-note maps have sixteen Poseidon4 levels. Each level consumes two position bits and takes the other three children in ascending order. TCAP derives genesis from both empty maps. Funded issuance uses a separate 32-level binary funding proof and consumes the recorded append index in the spent-note map.

An occupied leaf's Merkle path authenticates its key, balance, and nonce under the accepted predecessor. That checkpoint establishes the validity of the key and previous ranges. The circuit checks the key on first insertion and bounds every successor balance and nonce. Use a fresh pilot channel with the enabled verifying key generated for this circuit. The private roots and proofs are specific to that enrolled circuit. [Private map and balance constraints](checkpoint_operations.circom)

The public inputs are `scope`, `asset`, `previousRoot`, `nextRoot`, `firstSequence`, `receiptDigest`, `fundingRoot`, `fundingCount`, `withdrawalAmount`, `destinationHigh`, and `destinationLow`. For a burn, the destination limbs encode the exact payout token account. For a batch with zero withdrawal, both limbs are zero. [GPRU verifier](../../src/channel_checkpoint.rs) · [TCAP checkpoint](../../../tcap/programs/tcap/src/instructions/private_channel_checkpoint.rs)

The TCAP publication instruction carries four 128-byte opaque Memo records, two per slot, and the ordered intent commitments. TCAP combines the fixed-length bytes with the slot sequences, scope, and asset to derive the digest. The checkpoint binds that digest and the exact funded root/count pair to the latest head. Successful settlement advances two sequence positions and can pay one burn atomically from the route's vault.

The earlier proof-of-concept statements below use a synthetic 16-position balance tree and Baby Jubjub spending keys.

## Two-transfer statement

The six public fields are `scope`, `asset`, `previousRoot`, `nextRoot`, `firstSequence`, and `receiptDigest` in that order. A circuit proof authenticates each account against the evolving balance tree. It verifies the sender’s signature over the exact asset, private recipient, amount, spend nonce, and Memo digest. Both balance changes use the same nonzero amount. The sender’s nonce increments, and the second transfer starts at the first transfer’s successor root.

Each transfer authorization includes a nonzero private salt. The two ordered Memo byte strings are hashed with SHA-256 over `TSN_PC_MEMOS_V1` and one zero byte followed by a four-byte big-endian length and the bytes of each Memo. The digest is split high limb first into two 128-bit values. The circuit commits both limbs and the signed intent to the receipt at its assigned sequence. The proof binds an ordered Poseidon digest of the two receipts.

The receipt helper recomputes the batch digest from the ordered opaque intent commitments and associated Memos. This batch always proves two actual transfers, so the circuit shape and receipt publication reveal their count.

## Custody statement

The composite circuit proves one funded mint, two sequential transfers, and one signed burn. It uses the six transfer fields, followed by `fundingRoot`, `fundingCount`, `withdrawalAmount`, `destinationHigh`, `destinationLow`, `withdrawalClaim`, `memoHigh`, and `memoLow`. Each public state root commits to the private balance root and a depth-16 spent-note tree under the channel scope and asset. The intermediate roots remain private.

The mint verifies a TCAP-formatted funded note under a 32-level funding path. Its opening binds the credited amount and private recipient key and position before funding. It adds exactly the backed amount and inserts a secret-derived spend marker. The transfers start from that minted balance state. The burn spends from the final transfer root and increments the owner's spend nonce. Its signature binds the asset, sequence, amount, exact 32-byte destination, and burn Memo hash. The Memo hash uses SHA-256 over `TSN_PC_BURN_MEMO_V1`, one zero byte, and the Memo bytes. Split the hash and destination into two big-endian 128-bit limbs, high first.

## Devnet acceptance boundary

Devnet acceptance requires matching circuit and program artifacts, an enabled enrolled verifier, and finalized deposits, publication, checkpoint execution, and payout from the isolated route. Validate that altered or stale statement fields and incorrect payout accounts fail. TIP position assignment and enrollment, upstream execution and adapter authorization, owner recovery encryption, and operator-independent exits remain integration work. [Experiment and validation](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/laboratory/experiments/EXP-20261209-private-channel-validity-batch.md)

## Run on a development machine

The tests reuse the existing locked Circom, Circomlib, and SnarkJS toolchain. Install this package’s locked synthetic fixture dependencies from this directory. [Hidden-head toolchain setup](../../circuits/hidden_head_v1/README.md)

```bash
npm ci --ignore-scripts
npm test
```

The test compiles both circuits in a scratch directory under ignored `build/`, checks both valid witnesses against the R1CS, and rejects mutated witnesses and incomplete published receipts. To generate and verify development proofs, pass a compatible prepared Powers of Tau file by absolute path.

```bash
node tools/check.mjs --ptau /absolute/path/to/prepared.ptau
```

The proof run creates one fresh development key per circuit and checks the original statements and altered public inputs. The command uses synthetic inputs and runs offline.

## Run the checkpoint fixtures

From this directory, run the separate checkpoint script with the same locked dependencies. It compiles `checkpoint.circom`, checks the synthetic witnesses and public inputs, and rejects altered operations and malformed Memo publications.

```bash
node tools/check-checkpoint.mjs
```

Pass a compatible prepared Powers of Tau file to generate and verify the deposit, transfer, and withdrawal development proofs and test altered public statements. Add `--keep` to retain the generated artifacts in the reported local build directory.

```bash
node tools/check-checkpoint.mjs --ptau /absolute/path/to/prepared.ptau --keep
```
