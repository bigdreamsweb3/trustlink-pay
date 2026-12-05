# Chapter 1 · Programs, accounts, and transactions

A Solana program is executable code at a public address. A program runs when a transaction or another program invokes it. The runtime gives the program instruction data and access to the accounts specified for the invocation. Durable application state lives in accounts, so an engineer reading a program must follow both the handler and the accounts it can use. [Solana programs](https://solana.com/developers/docs/core/programs) · [Solana accounts](https://solana.com/developers/docs/core/accounts)

## An instruction is one request to a program

A client constructs an instruction with a program ID, an ordered list of account metadata, and instruction data bytes. The metadata identifies accounts and requests signer and writable privileges. The instruction data identifies the action and carries any arguments. A transaction groups one or more instructions, adds a fee payer and a lifetime, and carries the signatures required by its message. It is possible for the fee payer and the instruction authority to be different accounts. [Solana instructions](https://solana.com/developers/docs/core/instructions) · [Solana transactions](https://solana.com/developers/docs/core/transactions)

The program rarely treats success as a single check. Solana verifies the transaction signatures and enforces runtime rules. The program then checks the meaning of its inputs. For example, a future PRM reserve instruction would need to verify that the approving signer represents the expected protocol authority and that the requested operation matches the approved terms. A signature establishes who signed a message. The program decides what that signature authorizes.

## Account data and authority

A Solana account has an address, a lamport balance, an owner program, and data. A program can generally modify the data of writable accounts it owns. Other programs or clients may read public account data. Writable privilege permits an account to be modified during the invocation, subject to the runtime’s ownership rules and the program’s own checks. A signer privilege tells the program that the invocation has a valid signature or a runtime-authorized PDA signer. These privileges are separate. [Solana account structure and ownership](https://solana.com/developers/docs/core/accounts/account-structure)

An SPL token account illustrates the difference between the runtime owner and an application authority. The runtime owner is the token program. The token account’s data includes a separate token authority. A transfer uses the token program’s instruction and must satisfy its authority rules. PRM’s planned asset operations will use the same distinction when one program authorizes an operation executed by another. [Solana token accounts](https://solana.com/developers/docs/tokens)

## Trace the first PRM instruction

The PRM scaffold declares `ping` with a `Ping` account context. The context is empty and the handler returns success. An Anchor client would target the PRM program ID and encode the instruction discriminator, the bytes that select `ping`. The transaction still needs a fee payer even though this handler needs no application account. [PRM entrypoint](../../tsn-protocol/programs/prm/src/lib.rs) · [Anchor program structure](https://www.anchor-lang.com/docs/basics/program-structure)

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Solana runtime
    participant A as PRM Anchor entrypoint
    participant H as ping handler
    C->>R: Submit transaction with PRM instruction and required signature
    R->>A: Invoke the program with instruction data and accounts
    A->>A: Decode discriminator and validate Ping context
    A->>H: Call ping
    H-->>R: Return success
```

The diagram describes how this instruction would run on a validator with PRM deployed. The scaffold supplies source evidence for the handler and account context. A finalized transaction and its execution result will supply execution evidence once the lab is performed.

## Apply the model

Trace a hypothetical `ping` transaction and identify the program called, the signer paying the fee, the instruction data used for dispatch, and the application state that changes. The target is PRM, the fee payer signs the transaction, the discriminator selects `ping`, and the handler changes no application state. Use the same four checks when reading a state-changing instruction.

[Book contents](README.md) · [Next · The Anchor project](02-the-anchor-project.md)
