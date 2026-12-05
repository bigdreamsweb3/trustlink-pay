# Chapter 2 · The Anchor project

A program project separates build settings, workspace settings, and the Rust source that defines execution. PRM uses a single crate with its Anchor workspace at the same folder level.

## The PRM folder

In the repository, the Anchor workspace is `tsn-protocol/programs/prm/`. `Anchor.toml` belongs beside `Cargo.toml` because this folder is both the Anchor workspace root and the Rust package root. The Rust crate starts at `src/lib.rs`. The Node scripts in the root support development on the host. [PRM Anchor configuration](../../tsn-protocol/programs/prm/Anchor.toml) · [PRM Cargo manifest](../../tsn-protocol/programs/prm/Cargo.toml) · [PRM Rust entrypoint](../../tsn-protocol/programs/prm/src/lib.rs) · [PRM npm manifest](../../tsn-protocol/programs/prm/package.json)

```text
prm/
  Anchor.toml                 Anchor workspace and provider settings
  Cargo.toml                  Rust package and build settings
  src/
    lib.rs                    Rust library crate root and Anchor handlers
  package.json                Host-side npm command
  generate-prm-keypair.mjs    Host-side keypair generator
  run-in-wsl.mjs              Host-side Windows-to-WSL launcher
```

## What Cargo reads

`[package]` identifies the Rust package and selects the Rust 2021 edition. `[lib]` sets the crate name and output types. The `cdylib` output supports building a deployable Solana program with the SBF toolchain. The `lib` output supports compiling the crate as a Rust dependency. Solana’s validators execute the deployed SBF artifact. [The Cargo manifest](https://doc.rust-lang.org/cargo/reference/manifest.html) · [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment)

The manifest pins `anchor-lang` to `0.30.1` and `solana-program` to `1.18.26`. Features select how the source compiles. `cpi` enables `no-entrypoint` for a dependency build that uses the program interface. `idl-build` enables Anchor’s IDL-generation support. The release profile enables overflow checks for ordinary integer arithmetic. Explicitly checked arithmetic and business constraints will still be needed in handlers that account for assets. [PRM Cargo manifest](../../tsn-protocol/programs/prm/Cargo.toml) · [Cargo features](https://doc.rust-lang.org/cargo/reference/features.html)

## What Anchor reads

- **`[toolchain]`** records the workspace’s Anchor CLI version. The Cargo pin separately controls the Rust framework dependency, including its macros.
- **`[workspace]`** tells Anchor where to find the member program crate. `members = ["./"]` points to the crate at the workspace root.
- **`[programs.localnet]`** maps the name `prm` to the public program address when using the local network.
- **`[provider]`** selects the default cluster and wallet for Anchor operations that use them. The current cluster is Localnet. The wallet path is resolved in the environment running Anchor. The provider signer and program address are discussed separately in Chapter 3. [Anchor workspace configuration](https://www.anchor-lang.com/docs/references/anchor-toml) · [PRM Anchor configuration](../../tsn-protocol/programs/prm/Anchor.toml)

## From source to artifacts

During compilation, Rust starts with the crate root and expands Anchor’s macros into Rust code, including the instruction dispatcher. An SBF build produces a program binary. Anchor can also generate an Interface Description Language file, or IDL, that describes instructions, arguments, accounts, and types for client tooling. Build outputs, generated interface files, and a program account on a cluster are three separate objects. [Anchor IDL](https://www.anchor-lang.com/docs/basics/idl) · [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment)

The PRM workspace configuration and `declare_id!` were inspected and agree on the public ID. The build lesson will record the selected toolchain, resulting artifact, and observed outcome after the operator runs it. Use the [TSN operator guide](../RUN-YOUR-OWN-TSN.md) for the existing network’s operating procedures.

## Apply the model

If Anchor cannot locate PRM’s crate, inspect the working directory and `[workspace]` first. If Rust cannot resolve an Anchor macro, inspect Cargo’s dependency and feature selection. If a validator rejects a call to a deployed address, check the transaction’s program ID and that cluster’s deployed state before changing compiler settings.

[Previous · Programs, accounts, and transactions](01-programs-accounts-and-transactions.md) · [Book contents](README.md) · [Next · Program identity and local tooling](03-program-identity-and-local-tooling.md)
