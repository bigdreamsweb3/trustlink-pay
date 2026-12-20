# TIN Registrar

TIP means **Transfer Identity Protocol**.

It creates 10-digit payment identities for TrustLink Pay and other integrations.

## What Is This?

A TIN is a public payment identity.

Users can share a TIN instead of a wallet address. Apps can resolve the TIN to safe public identity information before payment.

## Why It Exists

Wallet addresses are hard to read and easy to track.

A TIN gives users a portable identity layer while allowing wallets, social identities, and verification records to stay behind the protocol.

## What The Program Stores

TIP stores identity records such as:

- TIN number
- SHA-256 owner pubkey commitment
- public display or legal-name status
- verification status
- encrypted social identities
- sensitive encrypted fields
- verification platform proof references

## Identity Encryption

Social identities such as WhatsApp, email, and X should be stored encrypted.

Sensitive data requires stronger access. It should require the TIN plus explicit user authorization before decryption.

## Verification Platforms

The program supports registered verification platform keys.

These platforms can sign identity proofs off-chain. The program can verify that the proof came from an authorized platform key.

## Devnet Program ID

```text
TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT
```

## Deploy Toolchain

Devnet enables sBPF v3 and disables new deployments and upgrades of v0–v2.
Build TIP in the shell where the v3-capable `cargo-build-sbf` is installed
and select `--arch v3` explicitly. On a Windows setup with the builder in
WSL, the root npm task forwards the build to Ubuntu. TIP pins `solana-program`
to `1.18.26`.

`Anchor.toml` leaves `solana_version` unset so Anchor does not select and
download a Solana toolchain. `deploy:doctor` checks the Agave 4 builder and
platform-tools v1.54 or newer. The deploy task uses `anchor deploy` with
the existing TIP program keypair and the selected Agave CLI on `PATH`.
Keep the lockfile pins for local Anchor and IDL checks.

- keep `Cargo.lock` at format version 3
- keep `blake3` at `1.5.5`
- keep `zeroize_derive` at `1.4.3`
- keep `proc-macro-crate` at `3.3.0`

After deployment, initialize the global registry state before issuing a
private TIN:

```bash
cd /path/to/trust-link
npm run tin:init-global -- \
  TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT \
  ~/.config/solana/id.json \
  100000000
```

This is an idempotent Devnet operation. It creates the global-state PDA once;
it does not issue a TIN. A fresh private TIN must subsequently be created
through the SDK, Node, and generic Cranker flow.

## Failed Deploy Buffers

After an interrupted upgrade, compare the retained buffer and deployed
ProgramData with the intended artifact before retrying. Preserve the buffer
signer to resume the same artifact. For a v3 replacement of a failed v0
upload, use a different buffer so the existing one can be reconciled separately.

## Related Docs

- `docs/TIP.md`
- `docs/DEPLOYMENT.md`
- `docs/INTEGRATION.md`
