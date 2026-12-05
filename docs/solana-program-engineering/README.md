# Solana Program Engineering

*TrustLink Labs textbook*

This textbook teaches Solana program engineering through the Private Reserve Module (PRM). It is for readers who can follow a function body and want to understand the surrounding structure. It follows a transaction to its Rust handler and explains where programs keep state and which checks grant authority to act.

Start with the small Anchor scaffold. Its single `ping` instruction gives us a clean way to trace execution before adding state or custody. Later chapters will use that same trace to explain how TSN binds a reserve operation to a liability action. The underlying lessons apply to other Solana programs.

## Part I · Structure and execution

1. [Programs, accounts, and transactions](01-programs-accounts-and-transactions.md) — follow a Solana instruction from a client to the program and identify where persistent state lives.
2. [The Anchor project](02-the-anchor-project.md) — read the folder layout, Cargo manifest, and Anchor workspace configuration.
3. [Program identity and local tooling](03-program-identity-and-local-tooling.md) — connect the program keypair, public address, CLI wallet, and Node/WSL helper.
4. [From a Rust function to a Solana instruction](04-from-rust-function-to-solana-instruction.md) — follow Anchor dispatch and distinguish Rust visibility from runtime account privileges.
5. [Building the first SBF artifact](05-building-the-first-sbf-artifact.md) — trace dependency resolution and check the program binary produced by the build.

## Further parts

The next part will cover inspecting the interface and executing a local smoke test. Subsequent parts will introduce account serialization and sizing, PDA derivation, program ownership, signer constraints, authorized CPI, failed-transaction tests, and evidence-based deployment. The PRM case study will eventually cover shielded custody and integration with TCAP, once the relevant contracts and experiments exist.

## Reading and lab method

For each new file, identify its folder, the tool that reads it, and the inputs or guarantees it contributes. Follow the lesson through to an actual instruction, account check, or build artifact. Keep these evidence levels separate as the project grows.

- **Source** establishes the declared instruction, configuration, and checks visible in code.
- **Build** establishes that a specified toolchain produced an artifact.
- **Execution** establishes an observed outcome on a specified runtime or cluster.
- **Security** requires checking rejection cases and the assumptions that the successful case relies on.

The PRM case study is **experimental**. The operator generated a prefixed program address, and the first successful local SBF build produced an inspected `prm.so` on December 5, 2026. IDL generation, deployment and execution of `ping` remain unverified. [Build evidence](05-building-the-first-sbf-artifact.md#build-evidence--december-5-2026) · [Documentation evidence standard](../DOCUMENTATION_MAINTENANCE.md)

[Start Chapter 1](01-programs-accounts-and-transactions.md) · [TrustLink documentation](../README.md)
