# TrustLink Protocol Workspace

This is the standalone Anchor workspace for the TSNP on-chain settlement program.

## Layout

- `Anchor.toml`
- `Cargo.toml`
- `programs/trustlink-escrow`
- `tests/`

## Build And Deploy

Devnet enables sBPF v3 and disables new deployments and upgrades of v0–v2.
Build Devnet artifacts with an sBPF v3 toolchain and pass `--arch v3` explicitly
to `cargo-build-sbf`. When the SBF toolchain is installed in WSL, build from
WSL Bash. The program's Rust dependencies remain pinned to Solana `1.18.26`
and Anchor `0.30.1`.

`Anchor.toml` leaves `solana_version` unset so Anchor does not select and
download a Solana toolchain. `deploy:doctor` checks the Agave 4 builder and
platform-tools v1.54 or newer. The deploy task uses `anchor deploy` with
the existing TSNP program keypair and the selected Agave CLI on `PATH`.
Keep the lockfile pins for local Anchor and IDL checks.

- keep `Cargo.lock` at format version 3
- keep `blake3` at `1.5.5`
- keep `zeroize_derive` at `1.4.3`
- keep `proc-macro-crate` at `3.3.0`

After an interrupted upgrade, compare the retained buffer and deployed
ProgramData with the intended artifact before retrying. Preserve the buffer
signer to resume the same artifact. For a v3 replacement of a failed v0
upload, use a different buffer so the existing one can be reconciled separately.

## Test

```bash
cd tsn/protocol
anchor test
```

Backend no longer owns protocol source files; it consumes the deployed TSNP program and TSN infrastructure interfaces.
