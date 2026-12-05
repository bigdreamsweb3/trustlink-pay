# Canonical implementation map

**Status: EXPERIMENTAL first-release v1 private credit, reviewed 2026-11-16.** This map follows the current source contract in [ADR-005](decisions/ADR-005-private-amount-and-adaptive-pools.md) and [credit ABI](credit-abi.md). The [November 16 checkpoint](experiments/EXP-20261116-private-credit-epoch.md) verifies two finalized private credits and their complete aggregate accounting; general unlinkability, owner recovery and mixed-action execution remain separate checks. November 2–5 receipts remain evidence for their historical amount-public ABIs.

## Repository boundaries

The workspace root is `trust-link`. Independent `.git` boundaries exist at the root, `tsn-protocol`, `research/Trustlink-Research`, and `pitch-deck`. No separate `.git` boundary was found inside `tsn-protocol/tsn-docs` or the individual service directories during this inspection. Some paths are represented in overlapping parent checkouts; inspect the owning checkout before making a Git operation. Package repository metadata and `.gitmodules` are declarations, not proof of a present independent checkout.

The root `.gitmodules` lists Node, mempool UI and epoch-record paths, while package metadata refers to other service repositories. The [docs pull script](../../scripts/pull-tsn-docs.mjs) requires a clean standalone docs checkout and refuses an existing non-standalone directory. It must not be used to refresh this populated documentation tree. The root has no `.github` directory; the inspected protocol checkout contains [a Mintlify trigger workflow](../../tsn-protocol/.github/workflows/trigger-docs.yml), not a documentation correctness pipeline.

## Components and control flow

```mermaid
flowchart LR
  App[Application and sender wallet] --> SDK[TSN SDK]
  SDK --> N[Receiver public Node facade]
  N --> R[Receiver durable ingress]
  V[Local Node outbound lease and verification] --> R
  V --> TIP[TIP identity and shared route root]
  R --> C[Cranker leased execution]
  C --> D[TCAP wallet deposit]
  D --> F[Confirmed funding evidence]
  F --> R
  V --> W[Root-selected witness and local prover]
  W --> R
  C --> M[Mother-authorized TSNP call and Memo]
  M --> T[TCAP credit validation]
  T --> G[GPRU proof verification]
  G --> T
  T --> S[Atomic head/nullifier root and epoch digest]
  S --> O[Owner Memo recovery and reconciliation]
  S --> E[Grouped epoch proof prepared by Node]
  E --> R
  C --> Q[TCAP and GPRU aggregate liability accounting]
```

Receiver stores encrypted application requests; the local Node claims them over outbound HTTPS and dispatches its existing facade in-process. Receiver owns durable coordination, not private balance authority. Node independently resolves the recipient route and verifies funding. Cranker validates Node's signed execution projection and submits the permitted transaction. Mother authority co-signs the inspected settlement; TCAP calls GPRU as part of its own validation. GPRU does not receive custody of reserve tokens.

The [local relay checkpoint](../references/LOCAL-NODE-RELAY-20261125.md) records transport, cache and resource controls. Receiver now stores JSON records through a private D1 Worker; local cache metadata and exact replies do not grant leases. Node continues to validate downloaded work and RPC data.

## Native credit sequence

```mermaid
sequenceDiagram
  participant A as App / wallet
  participant N as Node
  participant R as Receiver
  participant C as Cranker
  participant P as Solana programs
  A->>A: Review TIN, asset, amount, fee and expiry
  A->>A: Sign canonical intent message
  A->>R: POST /node/intents, encrypted relay request
  N->>R: Pull relay job, forward authenticated funding ingress
  R-->>A: Accepted work identity / pending status
  N->>R: Lease RECEIVED funding
  N->>N: Verify message, recipient, asset and advisory wallet balance
  N->>R: Signed FUNDING_READY decision with private preparation
  A->>R: Owner-authenticated readiness relay request
  N->>R: Attested encrypted reply, Receiver returns it to app
  A->>A: Explicit funding approval with fresh blockhash and wallet signature
  A->>R: Complete original intent through durable relay
  N->>P: Check confirmed height for first attachment
  N->>R: Atomic attachment creates RECEIVED settlement reference
  N->>N: Reuse verified authorization to validate and simulate exact deposit
  N->>R: Signed VERIFIED decision
  C->>R: Claim VERIFIED funding
  C->>P: Submit unchanged wallet-signed deposit
  P-->>C: Confirmed reserve deposit
  C->>R: Report CONFIRMED funding
  R->>R: Make linked settlement eligible for Node verification
  N->>R: Lease settlement
  N->>P: Read confirmed funding, TIP root, TCAP state/funding roots and matching verifier
  N->>N: Reconstruct witness, encrypt Memo, prove and verify locally
  N->>R: Signed VERIFIED execution projection
  C->>R: Claim VERIFIED settlement
  C->>R: Queue current-lease authorization and exact unsigned signing request
  N->>R: Pull native request under original Cranker generation
  N->>N: Validate, select final fresh hash and Mother-sign unchanged statement
  N->>R: Attested encrypted signed V1 message, final hash/lifetime/context
  R-->>C: Return exact durable Node reply
  C->>C: Validate replacement, payer-sign and checkpoint final identity
  C->>P: Submit TSNP authorization call followed by Memo
  P->>P: TSNP -> TCAP -> GPRU checks
  P->>P: Advance shared root and append blinded epoch transcript
  C->>R: Report terminal CONFIRMED result
  A->>P: Verify signature, account state and owner action history
```

The sequence is a source description. Receiver creates the settlement reference at signed funding attachment, and its verification requires confirmed funding. Readiness reserves no funds and does not authorize Cranker execution. Node cannot prepare a usable settlement without pinned proving artifacts, root-matching witness snapshots and a matching initialized verifier; funding confirmation alone does not confer settlement authorization.

Node's authorization response binds the exact verified transition to Receiver's current lease ID/version/expiry and includes Cranker's required kind. The earlier incomplete envelope was corrected and tested locally. Node automatically reconstructs missing TIP membership snapshots from confirmed, indexed creation history before proving. Missing TCAP state snapshots or unavailable TIP history still stop preparation. For an admitted rejection after a Node repair, Receiver can requeue an unsubmitted settlement under version and execution-state checks while retaining confirmed funding for fresh verification. The diagram describes the source contract. The November 5 finalized reference receipt verifies one credit, with owner recovery still a separate check. [Operator recovery](../RUN-YOUR-OWN-TSN.md#12-diagnose-failures-without-repeating-uncertain-payments)

Signed funding now uses independent event-driven Node verification and independent Cranker submission, avoiding waits behind ordinary proofs or native authorization. Receiver atomically separates message-only `AUTHORIZATION` and completed `SIGNED_DEPOSIT` claims. The ordinary Node worker and native Cranker loop retain their serialized work and existing shared-root/lease checks; Cranker uses independent session counters and shares the existing thirty-per-minute lease budget. This changes scheduling without changing TCAP instructions, wallet-signed bytes or the twenty-block send guard. The [November 25 record](../references/FUNDING-ISOLATION-20261125.md) separates offline regressions from unverified loaded-service timing.

## State and public boundaries

Receiver work uses `RECEIVED`, `NODE_VERIFYING`, `VERIFIED`, `REJECTED`, `CRANKER_LEASED`, `SUBMITTED`, `CONFIRMED`, and `FAILED`. Its `stateVersion`, actor checks and leases control coordination. SDK intent statuses are a separate vocabulary (`pending`, `executed`, `settled`, failure variants); an application must not equate the two sets of strings.

TIP maintains commitment-addressed private identity records, owner recovery accounts and an append-only shared route root. TCAP maintains an asset registry, reserve state, accepted assets, a shared state root and a distinct global funded-note root. A successful `tcap_fund_v1` appends a leaf bound to its registered token and observed amount. Hidden-head credit proves that leaf's membership and a deterministic private-secret nullifier before changing the shared state root. GPRU's `GpruHiddenHeadVerifierV2` account stores circuit/key commitments and fourteen IC points for thirteen public inputs; the funding root is appended last.

The [private-credit ABI](credit-abi.md) has one current runtime and separate historical receipt readers. A single confirmed funded note can be credited without pool creation or source-count/release gating. The existing global funding account authenticates current and up to 128 retained root/count pairs; later deposits within that window preserve a proof's funding membership. Retired roots or shared-root/epoch races before signing require fresh verification; signed attempts require exact receipt reconciliation. Signature-only old deposits lack funded membership and require separate handling.

The credit exposes token, blinded amount commitment, roots, nullifier, successor points and encrypted Memo. Its actual amount is private, and its readonly reserve has no per-credit liability mutation. Separate proof-verified accounting publishes a complete 2–64-credit epoch total; sparse epochs or known amounts can still permit inference. The privacy target concerns public observers of TIN activity; Node is intentionally trusted with openings/routes and public wallet funding is an accepted boundary. Current registry/head correlations and public registration-owner binding still limit unlinkability, as recorded in [cryptography](cryptography.md#visibility-and-trust).

## Distinct instruction families

The [Wallet Deposit Intent catalog](../../tsn-protocol/contracts/wallet-deposit-intent-v1.json) treats reserve funding separately from its authorized settlement purpose. Retained `deposit_asset_commitment_v1` binds a destination commitment and `ConfidentialOwner`/`PublicWallet` mode, creates a pending claim and advances a per-asset commitment chain. No current SDK/service caller or claim settlement consumer was identified. Current native TIN-credit funding uses `tcap_fund_v1` and its distinct global funded-note tree; retained `deposit_reserve_asset_v1` adds reserve assets/pending obligations without a leaf or claim. Wallet delivery has a separate settlement contract and does not imply TIN-Credit; current native SDK/Receiver ingress still requires a TIN.

All deposit intents require private destination/action instructions under the selected contract, regardless of funding source or delivery type. Current native protection covers encrypted Receiver storage and staged public funding projections within the trusted Receiver/Node boundary. The retained claim exposes its settlement mode and metadata publicly and needs privacy work before integration; public wallet funding and limited coordination data remain separate observable boundaries.

The [offline-recipient transfer core](experiments/EXP-20261123-offline-recipient-transfer.md) implements a separate experimental two-head statement and witness preparation. It binds a same-asset sender debit and recipient point credit into one final root with zero fee-free reserve-category deltas. Only the sender supplies an opening and approval; the authenticated recipient point receives the same homomorphic amount/blinding increment used by existing deposit credit, without recipient participation. Two encrypted records support later owner recovery. It has no program entrypoint or service/XP execution path; existing deposit/credit behavior continues through the thirteen-input verifier and credit-only epoch accounting.

The TSNP library still exposes epoch-treasury funding, `AcceptedIntent`, Settlement DNA, private payout and refund instructions. They have distinct accounts and authorization requirements. They are not stages of the inspected TCAP hidden-head credit sequence. TCAP still exposes one-time-tip, debit, exit, governance and migration entrypoints; their presence does not establish current runtime reachability or production readiness.

DIP and cross-chain services occupy separate ingress, route and destination-execution boundaries. Circle CCTP is an external integration. A configured destination route, compiled adapter or published research paper does not prove a completed source-to-destination settlement.

## Evidence links

- [Receiver work contract](../../tsn-protocol/services/tsn-receiver/lib/work-contract.ts) and [store transitions](../../tsn-protocol/services/tsn-receiver/lib/store.ts).
- [Node verification and settlement functions](../../tsn-protocol/services/tsn-node/server.py), [witness store](../../tsn-protocol/services/tsn-node/hidden_head_witness.py), and [prover adapter](../../tsn-protocol/services/tsn-node/hidden_head_prover.py).
- [Cranker execution](../../tsn-protocol/services/tsn-cranker-op-daemon/scripts/cranker.ts).
- [TSNP library](../../tsn-protocol/programs/tsn/protocol/programs/trustlink-escrow/src/lib.rs), [TCAP library](../../tsn-protocol/programs/tcap/programs/tcap/src/lib.rs), and [GPRU verifier](../../tsn-protocol/programs/gpru/src/hidden_head.rs).
- [Existing TIN issuance flow](../protocol-flows/tin-creation/README.md) and [component records](components.md).

## TIN-Debit runtime

The [TIN-Debit contract](../../tsn-protocol/contracts/tin-debit-v1.json) defines a separate paired ownership action. Sender SDK recovery and explicit approval feed owner-authenticated Node ingress, encrypted Receiver coordination, Node proof/attestation and Cranker/Mother execution through TSNP → TCAP → GPRU. TCAP advances one shared root after both private balance changes and replay/Memo checks succeed. The recipient supplies no opening or signature and recovers its incoming credit later. Reserve tokens, reserve-category totals and the credit-only epoch transcript do not change.

Node preparation uses the same modular arithmetic/consent components as the circuit tools. Re-proving after an unrelated root advance preserves the sender's exact signed sequence, predecessor Memo, asset/opening, authorization and nullifier; a changed sender head fails. Receiver serializes shared-root work, preserves exact request identity and retains signed failed attempts until validated reconciliation or finalized expired unchanged-root nonexecution evidence. Source integration and local tests do not establish deployed program/verifier compatibility or a successful live debit.

## TIN-to-public-wallet exit development

The experimental v1 [exit circuit](../../tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/main.circom) authenticates one existing TIN balance under the shared root, subtracts the public payout amount and consumes a nullifier. The [TCAP instruction](../../tsn-protocol/programs/tcap/programs/tcap/src/instructions/tin_exit.rs) binds the proof to the actual token program, mint, wallet and canonical associated token account. TSNP authenticates Mother Escrow and signs for the proof-specific CPI. TCAP checks the immediately following recovery Memo, invokes GPRU, pays the exact amount and advances the root with the liability debit in the same transaction. The [SDK consent contract](../../tsn-protocol/sdks/tsn-sdk/src/tin-exit-authorization.ts) signs the amount, asset, destination, validity window and private balance opening.

TCAP requires governance approval for public exits and a reconciled reserve. The reserve extension tracks native pending and settled backing and protects the totals owed to older claims, including unconsumed legacy payout permits. A verified exit first spends native settled backing, then uses native pending backing for the remainder. The next epoch proves the original gross credit total and moves only gross less the pending payouts already made. Deposits bound native pending plus that payout total to the existing u64 proof range. [Backing implementation](../../tsn-protocol/programs/tcap/programs/tcap/src/native_exit_backing.rs)

The independent Prover prepares an exit from the SDK owner's signed approval, Node-authenticated context, and protected TIP and TCAP snapshots. Its registry accepts a pinned exit key set. The Node has a verification helper for an authenticated and enabled exit verifier account. Live activation still requires an authenticated executor, verifier enrollment, Receiver serialization against the shared root, exact Mother signing and Cranker submission, and SDK support for compact exit Memo recovery from finalized owner history. XP exposes payout review. The retained permit builders address the separate one-time TIP flow.

For public wallet-to-wallet payments, independent funding and payout can remove the direct wallet-to-wallet transfer from chain history. The endpoints, token amounts and timing of each SPL transfer stay public, and observers may correlate them with each other or with TIN registration history. A path for senders without a TIN needs its own funded-note redemption statement, with the same spend identity preventing a note from being used for both a TIN credit and a wallet payout.
