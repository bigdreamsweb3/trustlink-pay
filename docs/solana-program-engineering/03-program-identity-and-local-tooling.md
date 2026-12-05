# Chapter 3 · Program identity and local tooling

Before building PRM, establish its program address and distinguish it from the keys used to pay fees or authorize reserve operations. These roles appear together in development tools, but each one answers a different authority question.

## Track the four roles

- **Program keypair.** Its public address is the program ID chosen for the deployment. The operator generated the PRM program keypair locally. The secret file is kept in the PRM root as `prm-devnet-keypair.json`, a name covered by the repository’s keypair ignore rule.
- **Provider wallet.** Anchor uses the configured wallet for client operations that require a signer. It commonly pays transaction fees. Changing the provider wallet does not change a call’s intended program ID.
- **Upgrade authority.** For an upgradeable deployment, the loader records which authority can upgrade the deployed program. Inspect that authority on the target cluster before reasoning about upgrade control.
- **Program-derived address.** A PDA derives from seeds and a program ID. The runtime can grant signer privilege for it during a CPI via `invoke_signed` when the owning derivation program supplies the correct seeds. A PDA has no private keypair. PRM’s prospective custody PDA belongs to a later authorization lesson. [PRM provider configuration](../../tsn-protocol/programs/prm/Anchor.toml) · [Repository ignore rule](../../tsn-protocol/.gitignore) · [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment) · [Solana PDAs](https://solana.com/developers/docs/core/pda)

## Keep one program address across the tooling

`declare_id!` establishes the program ID in Rust. The `[programs.localnet]` mapping supplies the public address to Anchor’s Localnet workflow. The keypair provides the public address the operator intends to use at deployment. Keep all three aligned. A deployment command must select the intended keypair path, especially when a build tool uses a separate default path under `target/deploy/`. A Git ignore rule protects against ordinary accidental tracking. Keypair file contents and recovery material should stay in the operator’s local custody. [PRM Rust entrypoint](../../tsn-protocol/programs/prm/src/lib.rs) · [PRM Anchor configuration](../../tsn-protocol/programs/prm/Anchor.toml) · [Solana CLI keygen source](https://github.com/solana-labs/solana/blob/v1.18.26/keygen/src/keygen.rs)

A vanity address is a public key with a recognizable prefix. Solana’s `grind --starts-with prm:1` samples candidate keypairs until it finds one matching the lowercase prefix. The prefix helps people recognize the intended address. Authorization still requires checking the full public address and the signer or account constraints for the action. The actual PRM generator creates the CLI output in a temporary directory, verifies the public prefix, and copies the result to the fixed root filename with an exclusive write. It reuses an existing matching keypair. [Solana grind implementation](https://github.com/solana-labs/solana/blob/v1.18.26/keygen/src/keygen.rs) · [PRM generator](../../tsn-protocol/programs/prm/generate-prm-keypair.mjs)

## Follow the npm and WSL chain

`npm run keys:generate` reads the `scripts` entry in `package.json` and starts Node. The generator imports and calls `runInWsl` before running the key-generation work. The helper’s `export` makes that function available to other JavaScript modules. The import links the generator to that helper. On Windows, the helper passes the entry script and its arguments to Ubuntu through `wsl.exe`. Under Linux, the guard returns and the generator continues to `solana-keygen`. [PRM npm manifest](../../tsn-protocol/programs/prm/package.json) · [WSL helper](../../tsn-protocol/programs/prm/run-in-wsl.mjs) · [PRM generator](../../tsn-protocol/programs/prm/generate-prm-keypair.mjs)

The command is a local developer operation. The operator reported a successful prefix match, and the saved public address is present in the PRM source and Localnet configuration. This observation establishes the program identity used by the scaffold. The deployment and execution checks belong to later labs.

## Apply the model

Explain what would happen if the provider wallet changed, if the program keypair changed, or if the program ID used to derive a PDA changed. The provider selection can change fee payment. A replacement program keypair gives a different deployment address. Deriving the same seeds under another program ID yields a different PDA, which matters once a deployment has persistent accounts or authority over assets.

[Previous · The Anchor project](02-the-anchor-project.md) · [Book contents](README.md) · [Next · From a Rust function to a Solana instruction](04-from-rust-function-to-solana-instruction.md)
