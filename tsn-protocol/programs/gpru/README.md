# GPRU program

GPRU (Guarded Privacy Routing Unit) derives transaction-specific routing material and verifies hidden balance-head proofs. It does not hold tokens or regulate reserve liabilities. TIP manages TIN identity and route discovery; TCAP governs accepted assets, reserve liquidity, authorization, and atomic settlement state.

## Active circuits

- [Hidden-head credit](circuits/hidden_head_v1/README.md) uses 13 public inputs and 14 IC points. Node invokes `circuits/hidden_head_v1/scripts/node-prove.mjs` with its base `GPRU_` artifact settings.
- [TCAP epoch accounting](circuits/tcap_epoch_v1/main.circom) uses five public inputs and six IC points. Its adapter reads `GPRU_EPOCH_` settings.
- [TIN debit](circuits/hidden_head_tin_debit_v1/README.md) uses 26 public inputs and 27 IC points. Its adapter reads `GPRU_TIN_DEBIT_` settings.

The circuits share the tool installation in `circuits/hidden_head_v1` and keep separate proving artifacts. The [offline transfer experiment](research/hidden_head_transfer_v1/README.md) is kept under research.

The [experimental TIN exit circuit](circuits/hidden_head_tin_exit_v1/main.circom) uses 21 public inputs and 22 IC points. Its [verifier](src/tin_exit.rs) checks the current TCAP and TIP roots, the authorization slot and the hidden balance proof. The [TCAP payout](../tcap-protocol/programs/tcap/src/instructions/tin_exit.rs) binds that proof to the actual destination and updates the reserve and shared root atomically. Live enrollment and execution integration remain pending.

## Balance proof and Memo format

The hidden-head circuit commits to a per-TIN portfolio root, a map of TCAP token IDs to BabyJubjub Pedersen balance commitments. A wallet-funded credit proves membership for the funded amount and asset, advances the hidden TIN head and consumes the funding nullifier under the shared protocol root. The separate TIN debit proof updates both payment participants' hidden heads under the debit authorization.

The balance points are homomorphic commitments, not ciphertexts and not decryptable values. The Solana Memo prefix carries the successor portfolio root, selected-token point, action commitment, and a one-time encryption of the exact Pedersen blinding delta, followed by a DBrix Ledger stream. The Ledger stream contains the Secretbox-encrypted action record without a duplicate delta. Groth16 proves the published one-time ciphertext encrypts the same private delta used in the Pedersen transition; the owner decrypts the record, recovers that delta from the Memo ciphertext, and replays actions to reconstruct numeric balances.

This removes the previous Ristretto-ElGamal portfolio vector from the Memo contract. Ristretto remains part of GPRU's transaction-specific route-key and record-key derivation; it is not used as the balance-state proof representation. The Groth16 circuit and Memo now describe the same BabyJubjub Pedersen commitment transition.

## Settlement status and security boundary

For wallet-to-TIN credit, GPRU verifies the 13-input proof and binds it to the TCAP and TIP roots, an authenticated funding root and the proof-bound Memo. TCAP remains responsible for accepted-token checks, funding or owner authorization, reserve and liquidity checks, and atomic root advancement.

The Node's settlement builder remains fail-closed. A trusted source for the current hidden TIN head, predecessor portfolio root, and token-map witness is still required before it can create a valid proof. An owner-recovered Memo action must match the on-chain action kind, token, amount, action commitment, authorization commitment, and nullifier before it is included in reconstructed history. The owner balance-history SDK also checks its private predecessor sequence; it does not substitute for that witness source or establish RPC scan completeness. No credit, debit, or exit should be described as enabled solely because the circuit, verifier, Memo builder, or SDK helper exists.

The Secretbox-encrypted action is owner-readable. The circuit binds the blinding delta to a separate one-time BabyJubjub ciphertext in the Memo prefix; the owner derives the private scan secret from the recovered master seed and decrypts that exact delta. The owner SDK still compares decrypted action fields with the action and authorization values in the confirmed proof before accepting history. The Groth16 circuit does not hide public transaction metadata or replace TCAP's liquidity and authorization checks.

## Native Node adapter

The Node native library retains the Ristretto operations needed for one-time DNA keys and owner-encrypted Memo record key agreement. The former Ristretto encrypted-balance updater was removed because its ciphertext arithmetic had no relation to the BabyJubjub circuit proof.

Build the native library used by the Python adapter from the repository root:

```sh
cargo build --release --manifest-path tsn-protocol/programs/gpru/Cargo.toml
```

## Program identity and deployment

The program ID is `6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR`. Its local deployment keypair is stored at `gpru-program-keys/gpru-program-keypair.json` and is ignored by Git. Build and deploy only through the repository's configured scripts:

```sh
npm run gpru:program:build:devnet
npm run gpru:program:deploy:devnet
```

Use the artifact set that matches the enrolled verifier for the selected circuit. A change to the proving relation requires a matching artifact build and verifier enrollment.
