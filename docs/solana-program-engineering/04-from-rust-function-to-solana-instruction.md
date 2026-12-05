# Chapter 4 · From a Rust function to a Solana instruction

A Rust reader can understand the body of `ping` in seconds. The program-engineering skill is tracing how execution reaches that body, which checks run first, and which names are visible to Rust code or to a transaction client. PRM’s crate root keeps that path small enough to inspect end to end in source. [PRM entrypoint](../../tsn-protocol/programs/prm/src/lib.rs)

## Read the crate root by role

`use anchor_lang::prelude::*` brings common Anchor names into scope. Inside the `prm` module, `use super::*` brings names from the parent scope into the module as well, including the account context defined in the crate root. A Rust `use` controls how names can be written in that scope. A `pub use` declaration re-exports a name through the current module’s public API. In a larger program, this lets a crate expose a type from a stable path while organizing its implementation in separate files. [Rust module scope and re-exports](https://doc.rust-lang.org/book/ch07-04-bringing-paths-into-scope-with-the-use-keyword.html)

`pub mod prm` declares a public module. `pub fn ping` makes its function visible through the Rust module tree. `#[program]` marks the module as the source of Anchor instruction handlers. Anchor generates the entrypoint and dispatch logic for those handlers when the crate is built as a program. A public Rust helper in an ordinary module remains a source-level API. Its `pub` visibility grants no on-chain account privilege. [Anchor program macros](https://www.anchor-lang.com/docs/basics/program-structure)

## Follow the wire format

For PRM’s Anchor `0.30.1` setup, a standard global instruction uses the first eight bytes of the SHA-256 hash of `global:<instruction_name>` as its discriminator. For `ping`, the hash input is `global:ping`. Instruction arguments follow the discriminator when an instruction has arguments. The generated dispatcher reads the discriminator, deserializes the expected arguments, builds the account context, and calls the handler. The client can use the IDL to construct those bytes and the expected account metadata. [Anchor IDL and discriminators](https://www.anchor-lang.com/docs/basics/idl) · [PRM dependency pins](../../tsn-protocol/programs/prm/Cargo.toml)

The handler signature `pub fn ping(_ctx: Context<Ping>) -> Result<()>` takes the context Anchor constructs. The underscore prefix tells Rust the handler intentionally leaves that value unused. `Result<()>` returns success with an empty value or an error. The call to `Ok(())` is the entire application behavior in this scaffold. [PRM entrypoint](../../tsn-protocol/programs/prm/src/lib.rs)

## Read account validation before handler logic

`#[derive(Accounts)]` generates the context validation machinery for a struct. The fields and their constraints specify the accounts and checks. Future handlers may ask for a signer, impose an address or ownership constraint, or verify PDA seeds. For `pub struct Ping {}`, the context has no application accounts to validate. A future reserve instruction needs an explicit authorization check tied to the operation it performs. [Anchor account constraints](https://www.anchor-lang.com/docs/references/account-constraints)

A persistent state type is a separate declaration. In Anchor, `#[account]` is used to define a program account type with serialization and a discriminator. The instruction context tells Anchor which account instances the call accepts. The state type describes bytes stored in an account. This distinction will guide the first PRM account-design chapter. [Anchor account types](https://www.anchor-lang.com/docs/references/account-types) · [Anchor program structure](https://www.anchor-lang.com/docs/basics/program-structure)

## Apply the model

When you encounter an unfamiliar handler, locate its discriminator, context type, required signer and writable privileges, and state changes. For PRM’s scaffold, the discriminator derives from `global:ping`, the context is empty, and the handler returns success without mutating application state. The next lab builds the artifact needed to exercise that dispatch path locally.

[Previous · Program identity and local tooling](03-program-identity-and-local-tooling.md) · [Book contents](README.md) · [Next · Building the first SBF artifact](05-building-the-first-sbf-artifact.md)
