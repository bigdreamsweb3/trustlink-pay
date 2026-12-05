# TSN operator guide and blockhash correction record

**Status: CURRENT bounded source/review record, 2026-11-05.** This checkpoint accompanies [Build and operate your own TSN](../RUN-YOUR-OWN-TSN.md) and the [required agent maintenance rule](../../.agents/tsn-operator-guide-policy.md). It does not certify a clean-machine installation, new independent network, production ceremony or complete owner-workflow recovery. One finalized reference funded-note credit is recorded below with its separate receipt-repair obligation.

## Source reconciliation

Reviewed root instructions, `.agents` terminology/change policy/index, documentation maintenance, Laboratory architecture/credit ABI, package scripts, deployment/setup helpers, TIP initializer/route append, Mother CLI inputs, TCAP initialization/asset registration, circuit setup/export, Node native library/prover/witness requirements, Receiver storage/lease contract, Cranker admission/funding submission and SDK/application integration. Existing README lifecycle diagrams retain their actors/accounting gates and now identify the post-amount-approval blockhash refresh.

The guide explicitly distinguishes fixed reference IDs from the source changes needed for a separate deployment. It records actual environment precedence, Windows DLL versus SBF/Linux builds, one-time funding root/V2 verifier enrollment, persistent artifact pins, canonical empty-state snapshot bootstrap and established-state recovery constraints. It links existing canonical records instead of creating a second ABI/proof specification.

## Supplied failures and inspected timing

Receiver funding work `e4e67e52-293a-4e3a-ae0e-31ebf0ba2592`, `57efffbd-5ae8-4a96-bade-722e8e973f5d` and `fb78c7a4-284d-4505-8b82-044faabeda92` was REJECTED during Node simulation. Ingress-to-decision intervals were approximately 15.7, 9.4 and 13.5 seconds. The rejection claimed no configured RPC recognized the signed deposit blockhash.

Funding `ae009498-4be6-461f-a126-81c29b0bf9be` reached VERIFIED and then FAILED at Cranker submission with `Blockhash not found`; its inspected record contained no result signature. The linked settlement's RECEIVED state does not establish execution. No failed record or private envelope was changed by this task.

The records lack the issuing bank, block height and wallet-approval timing needed to prove expiry versus bank lag for each historical attempt. A current public Devnet read returned its expected genesis and a fresh confirmed hash; `isBlockhashValid` returned true on that endpoint. The local gateway was unreachable from the diagnostic session. Current endpoint observations cannot reconstruct historical provider behavior.

## Corrected implementation

- XP obtains a fresh Node blockhash after canonical amount approval and immediately before transaction signing. Refresh requires the existing authenticated, unexpired prepared credit and does not extend its approval window.
- Gateway retries `simulateTransaction` bank rejection and `sendTransaction` preflight `BlockhashNotFound` across its ranked providers using the identical request. A program error remains a program error. It reports explicit hash invalidity only when every attempted provider answered; a transport failure leaves validity unknown.
- Node treats mixed blockhash rejection/transport or malformed responses as HTTP 503, rather than claiming every endpoint rejected the hash. It validates simulation result shape before accepting it.
- Node retries HTTP 5xx/transport unavailability while the current lease is renewed, inside the existing 600-second processing window. Validation/signature/program failures remain terminal. Lost leases/timeouts cancel work without a stale decision. Persistent failure still needs lease recovery and another authenticated wake/startup drain; no automatic success or refund is implied.

The fixes change client preparation and off-chain RPC handling. They do not change the program ABI, keys, configured program IDs or deployment helpers. Expired owner-signed bytes still require a new wallet signature after original-attempt reconciliation.

## Verification and remaining work

Focused offline regression commands:

```powershell
node --test scripts/tests/rpc-blockhash-failover.test.mjs scripts/tests/tin-xp-credit-preparation.test.mjs
Push-Location tsn-protocol/services/tsn-node
..\..\..\.venv\Scripts\python.exe -m unittest discover -s tests -p test_deposit_rpc.py
..\..\..\.venv\Scripts\python.exe -m unittest discover -s tests -p test_receiver_lease_renewal.py
Pop-Location
```

The first run passed 11 JavaScript tests, four deposit RPC tests and eight lease tests. Coverage includes unchanged request/wire handling, lagging and unavailable banks, terminal program rejection, wallet approval ordering, session expiry, note/account/amount binding, lease renewal/cancellation and temporary-failure recovery. Later source/result-shape and documentation validation results are recorded in the completion addition below.

No services were started/stopped, no transactions signed/submitted, no programs deployed and no Git commit/push performed. Existing program/activation/artifact setup supplied by the operator remains separate prior evidence. Operator reload and a fresh wallet-authorized credit are required to verify this correction live. Inspect funding signature/finality before repeating uncertain work; recover an already confirmed deposit through its linked settlement.

## Settlement Memo validation correction

The supplied November 5 log rejected `settlement-69f6df71a5e93936ae0ba0f2a451b30c` with `GPRU transaction record is missing its twelve public hidden-head inputs`. Read-only local Receiver inspection found its original funding `def3ee3a-b8f0-4ff1-89eb-03d0bdd7290b` CONFIRMED at version 5, with signature `24Qibbt6MSy9WPp6JTrMAzD3NHDRow8gcZXppbxoVmKMK8Mo7ru49PjA2VPxruXbBJfrSmjopnTp6Vg6atLzUiL7`. Settlement was REJECTED at version 3 with no Node/Cranker lease, authorization or execution result. Its restricted funding envelope remained present. This is stored coordination evidence; the deposit receipt was not independently reread on chain during this correction.

The exact error came from `validate_transaction_record_v1` in Node, called by full credit-digest validation after proof construction. Its length guard still required twelve inputs while Node proving, SDK serialization, Cranker and TSNP/TCAP/GPRU require thirteen with funding root last. The guard now requires exactly thirteen. Historical SDK receipt decoding remains unchanged. Full digest regressions pass for the current encrypted Memo and reject obsolete/extra counts, changed Memo field and funding-root substitution.

Receiver and the operator utility now allow recovery for this exact prior rejection, without a broad proof-error retry. Authentication, expected version, confirmed funding, immutable lineage and absence of execution state still gate requeue. Funding, original payload and rejection history remain intact; a new Node lease must verify/prove again. The utility also now matches Receiver support for an exact funded-root-change rejection.

After loading corrected Node and Receiver in the existing PowerShell service terminals, the operator can inspect the observed request from the repository root:

```powershell
.\.venv\Scripts\python.exe scripts/retry-settlement-snapshot.py `
  --work-id settlement-69f6df71a5e93936ae0ba0f2a451b30c --expected-version 3
```

The command is read-only. Version 3 is the inspected observation; use a newly observed version if the record changes. Add `--execute` only to requeue this eligible settlement after repair. It wakes Node and can lead to Cranker submission; it does not submit another deposit. No service reload, record mutation, recovery execution, signing or deployment was performed here.

## Completion verification

The final full Node suite ran 104 tests: 100 passed, two failed and two skipped. The failures remain the previously observed System Program base58 encoding test (`test_system_program_round_trip`, which returns 33 leading ones) and the TIP synchronization fixture lacking a funding-root `getAccountInfo` mock (`test_node_settlement_synchronizes_before_proving_and_blocks_on_missing_history`). Neither path was changed by this Memo correction. The full suite is not green.

Focused settlement validation/transport ran 12 tests successfully; the isolated authenticated Receiver recovery integration passed; four offline operator utility tests passed. These verify framing/digest and guarded recovery with mocks/fixtures, not an accepted Groth16 proof or live funded-note settlement. Final documentation and blockhash regression results follow below.

Final XP/gateway regressions passed 12/12 and Receiver `npm run typecheck` passed. The earlier four deposit-RPC and eight lease-renewal tests also pass in the full Node run above. The operator utility successfully inspected this live Receiver request without `--execute`, returning settlement REJECTED/version 3 and funding CONFIRMED/version 5; it made no requeue request. No funded-note settlement was submitted or finalized by this work.

Documentation inventory covers 274 pages, the claim register validated all 31 explicit evidence selectors, local link/navigation checks reported zero issues, and syntax validation compiled 103 MDX pages and parsed 39 Mermaid diagrams with zero failures. Scoped tracked whitespace and new-file trailing-whitespace checks passed. These checks do not verify visual rendering, clean-machine setup, deployed byte equality, independent-network automation or a live funded-note payment. Both documentation trees and affected service READMEs were updated; existing README actor/program diagrams need no Memo-validation change because execution ownership and account order are unchanged. The HTTP retry request shape and SDK exports are unchanged, so no interface/signature catalog regeneration was needed for this correction.

## Expired Cranker confirmation report

### Observed execution and lease timing

Read-only receipt reconciliation verified the operator's settlement `settlement-69f6df71a5e93936ae0ba0f2a451b30c`, signature `2U9KCqFjxvVuRbW8UZVAQ5ecWHT5cAQdz4ZStc5hcLKbRZ5cW1uzwkqhiQHCRV82XzGfnmp5tghPXk7pFq5TWT8V`, finalized at slot **518977204**, advancing TCAP sequence to **5**. Its 3,044-byte V1 wire matched both signatures, the exact authorized thirteen-input instruction and Memo, fourteen canonical TSNP accounts, confirmed original funding and resulting shared root. The original funding remains CONFIRMED/version 5 with signature `24Qibbt6MSy9WPp6JTrMAzD3NHDRow8gcZXppbxoVmKMK8Mo7ru49PjA2VPxruXbBJfrSmjopnTp6Vg6atLzUiL7`. This verifies one reference credit; it does not verify owner Memo/history recovery, deployed-byte equality, independent-network replay or general unlinkability.

Receiver's Cranker lease expired at **15:03:53.607Z**, while the confirmation report began at **15:03:53.887Z**, 280 milliseconds later. Node authorization and Mother co-signing consumed most of the original 60-second lease. The old daemon treated the rejected CONFIRMED report as a processing failure and attempted FAILED with the same signature. Receiver subsequently retained FAILED/version **9**, its original authorization and durable signed checkpoint. This coordination state did not undo finalized execution.

The earlier `CRANKER_RPC_UNAVAILABLE` Mother-DNA challenge failure is separate RPC availability trouble. Receiver retries configured RPC reads, and Cranker continues polling after challenge failures; the historical provider-side cause remains unknown. Lease expiry in this settlement is established by the stored timestamps.

### Corrected report contract

The existing authenticated Cranker CONFIRMED PATCH now handles lease/version conflicts through finalized receipt reconciliation. It requires the durable signed attempt, original reporting payer, exact expired authorization/lease generation and expected leased version or immediately reclaimed FAILED version. Both signatures, wire hash/size/blockhash, canonical accounts, exact instruction/Memo, confirmed funding and resulting TCAP root must match. During RPC reads, ordinary expiry reclamation may change only coordination fields; immutable context is compared again inside the storage transaction before mutation. Changed authorization, payer, checkpoint, version or receipt is rejected. Signing authority is not extended.

Cranker retries temporary receipt/finality/RPC or report transport failures with the identical confirmation body up to six times. Each attempt has a 25-second deadline covering authentication, report requests and body reads; retries wait five seconds. Authorization and receipt mismatches are not retried. Remaining failure preserves the confirmed signature as a pending receipt instead of submitting a misleading FAILED report. A lost accepted response can replay the same terminal report under Receiver's existing signature idempotency contract. This path never rebuilds or broadcasts a transaction.

### Verification and operator recovery

Receiver `npm test` passed typechecking and all **17** tests. Its signed synthetic receipt integration covers expired/reclaimed leases, concurrent reclamation, payer/wire/signature/version/authorization mismatch, unavailable finality, immutable context and idempotent reports. Cranker `node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` passed, and `node --import tsx --test tests/confirmed-report.test.ts` passed **7** tests for finality delay, a lost accepted response, deadlines, bounded availability failure, mismatched authorization/receipts and the pending-confirmation branch. These are offline contracts, separate from the live read-only finalized receipt observation. The prior full Node suite's two unrelated failures remain recorded above.

Reload Receiver and Cranker in the existing PowerShell service terminals to load future reporting fixes. For the existing FAILED record, run this from the repository root to verify the finalized receipt without changing status:

```powershell
.\.venv\Scripts\python.exe scripts/reconcile-settlement-receipt.py `
  --work-id settlement-69f6df71a5e93936ae0ba0f2a451b30c `
  --expected-version 9 `
  --signature 2U9KCqFjxvVuRbW8UZVAQ5ecWHT5cAQdz4ZStc5hcLKbRZ5cW1uzwkqhiQHCRV82XzGfnmp5tghPXk7pFq5TWT8V
```

The preview succeeded against the live Receiver and verified finalized slot 518977204/sequence 5. Version 9 is the observed record version; use a newly inspected version if it changes. Add `--execute` only to repair Receiver's receipt status at the next version. This authenticated operation verifies the same receipt, clears completed leases/authorization and retains history; it does not wake Node, repeat funding/settlement, submit transactions or refund funds. No receipt mutation, service reload, signing, submission, deployment or Git commit/push was performed by this fix.

### Documentation completion for the late report correction

Interface discovery regenerated **16** Node routes, **15** schemas and **23** Receiver handlers; the Rust declaration inventory was unchanged in scope. Documentation inventory covered **274** pages, all **33** explicit claim selectors passed, local link/navigation checks found **zero** issues, and MDX/Mermaid validation compiled **103** pages and parsed **39** diagrams with **zero** failures. Tracked scoped whitespace and trailing-whitespace inspection of **23** affected source/document files passed. Parsing does not establish visual rendering or future live reporting after service reload.

Implementation changes are in Receiver `lib/settlement-reconciliation.ts`, Cranker work PATCH and its reconciliation/retry tests, plus Cranker `src/receiver/confirmed-report.ts`, daemon reporting and the seven report tests. Internal updates cover `RUN-YOUR-OWN-TSN.md`, `DOCUMENTATION_STATUS.md`, Laboratory architecture/credit ABI/transaction/reconciliation records, the funded-note experiment's appended checkpoint and this operator record. Public updates cover the operator entry, Receiver/Cranker guides, service API and hidden-head guide; both affected service READMEs were synchronized. Generated HTTP/interface, page/claim and syntax/link reports were refreshed. Existing root/protocol README actor/program diagrams were reviewed: receipt reconciliation changes coordination after execution, while their funding/authorization/CPI/owner-recovery sequence remains applicable. No SDK export or program ABI change was introduced by this correction.

## TCAP credit account decoding correction, 2026-11-15

The retained original TCAP artifact at `tsn-protocol/programs/tcap/target/deploy/tcap.so` has SHA-256 `ae578f2b04dd7f80eac99969c9c778cfbf4980e075160420644f0885b35f6c8c`. Its generated `CreditGpruMemoV2::try_accounts` uses a direct stack displacement of 4,392 bytes and a derived address displacement of 4,192, both beyond SBF's 4,096-byte frame. The synthetic [compiled-program regression](../../scripts/tests/test_tcap_credit_sbf.py) reproduces a stack access violation without Receiver data, private notes, keys, real proof material, network access or transaction signing.

Heap-backed config, shared root, asset and reserve accounts reduce the corrected validator's deepest direct displacement to 3,496 bytes and derived address displacement to 3,352. Handler and dispatch remain within 4,096 bytes. The isolated artifact at `protocol-test-runs/tcap-credit-stack-20261115/deploy/tcap.so` has SHA-256 `2c0aae8f332c084f737ef52ceea26686d37e061ab36729a96eea65dfbf2ce557`. Its offline locked `cargo build-sbf` completed with 21 existing Anchor/unused warnings and no stack-offset warning. The original deployment artifact/keypairs were not replaced. Local `evidence.json`, build log and before/after test logs remain in that ignored test directory; they are development evidence rather than required runtime configuration.

From the root in PowerShell, run the corrected compiled-program fixture with:

```powershell
.\.venv\Scripts\python.exe scripts/tests/test_tcap_credit_sbf.py protocol-test-runs/tcap-credit-stack-20261115/deploy/tcap.so
```

Four test methods cover 13 synthetic cases. Direct TCAP calls with current/retained full-width funding roots reach a deliberate authorization-commitment mismatch (`6008`) for both absent and existing epochs. Synthetic TSNP calls with a matching Mother account and authorization digest through the existing binary reach TCAP and reject at the deliberately expired slot (`6012`), after funding and authorization binding checks. Zero, unrecorded, noncanonical and malformed-history contexts still reject with `6023`. Independent review repeated the original nine direct cases against both artifacts and verified disassembly; the root run passed all 13 final cases. TSNP's offline locked isolated SBF build against the boxed TCAP dependency also completed successfully, with four existing warnings. It is byte-identical to the original TSNP artifact (SHA-256 `1e8d4d2ffafb1b5a36c173664928bdad509dc86fce6bd42796ea83ca0ab6243b`), so this fix requires only the corrected TCAP deployment. These tests establish account/argument decoding, CPI serialization and funding guards, not real Groth16 proof acceptance, a confirmed private credit or owner recovery.

Other offline commands passed: `npm --prefix tsn-protocol/services/tsn-receiver test` (typecheck and 46 tests); `node --test tsn-protocol/sdks/tsn-sdk/tests/funding-note.test.mjs tsn-protocol/sdks/tsn-sdk/tests/signed-funding-deposit.test.mjs` (11 tests); and, from the Cranker service directory, `node --import tsx --test tests/funding-root.test.ts tests/settlement-transport.test.ts` (7 tests). From the Node service directory, the root virtual environment imported `server` before discovering `test_funding_note.py`, `test_global_funding_credit.py` and `test_hidden_head_transport.py`, passing 27 tests under the existing native-library settings. These are focused checks; the previously recorded unrelated full-suite failures were not reclassified.

The existing Receiver lock retry needs no further code edit: its isolated tests verify up to eight exclusive-open attempts for `EPERM`/`EACCES`, totaling 1,120 ms scheduled delay, without access-error lock deletion. Persistent errors still fail. This scoped check does not establish general crash-safe locking or change the adapter's separate existing age-based stale-lock handling.

The [internal guide](../RUN-YOUR-OWN-TSN.md#12-diagnose-failures-without-repeating-uncertain-payments), [credit ABI](../laboratory/credit-abi.md) and public TCAP capability boundary were synchronized. Root/protocol README diagrams, SDK exports, TSNP serialization and GPRU proof requirements were reviewed; their data flow and ABI need no change for heap storage. No new agent rule or public installation page is needed. Interface discovery regenerated 16 Node routes, 15 schemas, 26 Receiver handlers and the current Rust declarations. Documentation inventory covered 276 pages; all 36 explicit claim selectors passed; local links/navigation reported zero issues; MDX compilation passed 102 pages and Mermaid parsing passed 38 diagrams with zero failures. Scoped whitespace checks passed. These checks do not verify visual rendering or live execution. The current failed holder remains a separate signed attempt; the read-only resolver could not connect to the local Receiver, and no recovery/deployment/service/signing/Git mutation was performed. Verify the corrected deployment before inspecting and explicitly resolving that attempt, then independently verify fresh private credit and owner recovery.

## TCAP deployment DNS checkpoint, 2026-11-15

The operator's later build completed with the existing 21 warnings and produced the 1,617,120-byte standard TCAP artifact. Its SHA-256 matches the isolated tested correction (`2c0aae8f332c084f737ef52ceea26686d37e061ab36729a96eea65dfbf2ce557`); all four SBF test methods/13 cases passed again against that standard artifact. The reported wrapper failure occurred in its pre-upload ProgramData inspection because WSL could not resolve the configured Helius hostname. Source places buffer preparation, capacity extension and upload after that inspection. This log does not establish a deployed upgrade.

Subsequent read-only WSL checks resolved both provider hostnames and successfully queried public Devnet. TCAP remained at deployment slot 521823595, with ProgramData capacity 1,636,352 bytes and authority `78AacdSEWquuus5QyU654C7Gjb6gFb8okLNb8v1hn5MX`. Capacity exceeds the checked artifact size. The wrapper's cluster-first resolution explains why setting `ANCHOR_PROVIDER_URL` alone cannot replace its configured Helius URL; no deployment helper or RPC configuration was changed.

From the repository root in the operator's WSL prompt, this direct CLI command selects public Devnet for the existing artifact and preserves the checked capacity. The wallet must remain the matching existing upgrade authority; do not substitute a new keypair.

```bash
cd tsn-protocol/programs/tcap
solana program deploy target/deploy/tcap.so \
  --program-id target/deploy/tcap-keypair.json \
  --keypair "$HOME/.config/solana/id.json" \
  --upgrade-authority "$HOME/.config/solana/id.json" \
  --url https://api.devnet.solana.com \
  --use-rpc --commitment confirmed --max-sign-attempts 20 \
  --max-len 1636352
```

`solana program deploy --help` confirmed these options on the current WSL CLI. The assistant did not execute deployment, create a buffer, sign, control services or mutate Receiver work. After the operator runs it, inspect the program and compare deployed bytes before failed-attempt recovery or claiming private credit success. RPC/DNS reachability is time-sensitive; these successful reads do not guarantee a later upload.

## Deployment wrapper RPC recovery correction, 2026-11-15

The operator explicitly requested a repair to `npm run tcap:program:deploy:devnet` after the DNS checkpoint above. The earlier failure happened after a successful build but before buffer preparation or upload; the later direct CLI upload showed expired-blockhash retries, and its final outcome remains unverified. These observations do not establish a compiler failure or a completed upgrade.

The [deployment wrapper](../../scripts/devnet-program-deploy.mjs) now retries read-only genesis/capacity/post-deploy inspection for concrete DNS, connection, timeout, HTTP 429 and server failures. Its default is three attempts with two- and four-second waits and a thirty-second timeout per command; `TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS` accepts 1–5. Configured `Anchor.toml` cluster priority is preserved, with a new deliberate `TRUSTLINK_DEPLOY_RPC_URL` override above it. A repeatedly unavailable endpoint permits a backup selected by `TRUSTLINK_DEPLOY_RPC_FALLBACK_URL`, defaulting to public Devnet; `none` disables the backup. Each candidate must return Devnet genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` before complete capacity inspection and any buffer/transaction operation. Authentication, certificate, wrong-genesis, malformed capacity and other program/account errors stop without fallback. A genuine missing program permits an initial deployment after cluster and keypair identity checks.

The selected endpoint drives capacity, any required extension, upload and post-deploy inspection together. Transport recovery retains the same endpoint and buffer signer. Existing npm aliases still select TCAP/GPRU RPC-first and TSNP/all QUIC-first with one recovery round; direct wrapper invocation accepts explicit transport and 1–5 rounds, defaulting to RPC-first/three. A returned-success upload followed by failed or malformed inspection reports incomplete verification and retains the auto signer. Exhausted uploads no longer claim the existing program was untouched; reconcile chain state before resuming. Program IDs, program/authority keys, saved RPC configuration, capacity headroom and participating protocol/service contracts were preserved. Windows arguments containing drive paths now map to WSL paths, and command/captured-read diagnostics redact provider user information, path tokens and query values without retaining raw spawn arguments.

From the repository root in PowerShell, the offline verification command is:

```powershell
node --test scripts/tests/devnet-program-deploy.test.mjs scripts/tests/tip-program-deploy.test.mjs
```

All 43 tests passed: 38 new wrapper regressions and five existing TIP regressions. The wrapper tests intercept every child command and reject network access, using synthetic temporary files rather than checkout wallets, artifacts or configuration. They cover same-provider retries, configured/dedicated RPC selection, verified fallback, initial deployment, capacity extension, same-buffer transport recovery, incomplete post-deploy verification, permanent numeric account/TLS errors, strict retry settings, credential redaction and Windows/WSL quoting. `node --check` and scoped tracked whitespace checks passed. Independent review verified the CLI's `genesis-hash --url` option and tested eleven isolated availability-classifier cases. These checks do not exercise real RPC upload throughput, blockhash expiry on chain, clean-machine installation or deployed-byte agreement.

The same wrapper suite ran in the operator's WSL environment, passing 37 tests with the Windows-only forwarding case skipped. That case passed in the Windows run. Both runs used intercepted CLI calls; neither tested a real deployment.

The [operator guide](../RUN-YOUR-OWN-TSN.md) and [build/deploy guide](../DEVNET-BUILD-DEPLOY.md) now state exact precedence and recovery settings. Both documentation trees and root/protocol README command/diagram references were inspected; no public API, SDK export, account layout or actor-flow change requires updates there, and the internal self-hosting guide remains unpublished. No agent-rule change is required because the existing operator-guide policy covers this method. The assistant performed no deployment, signing, service operation, Receiver recovery, commit or push.

Documentation inventory covers 276 pages and the claim register validates all 36 explicit selectors. Local link/navigation checks found zero issues; syntax validation compiled 102 MDX pages and parsed 38 Mermaid diagrams without failures. Script/test syntax, scoped tracked whitespace and new-test trailing-whitespace checks passed. These checks do not verify remote links, visual rendering or the operator's ongoing direct upload.

## Corrected TCAP deployment verified, 2026-11-15

The operator subsequently completed `npm run tcap:program:deploy:devnet` through the configured Helius endpoint on the first RPC upload attempt. The supplied log reports ProgramData capacity 1,636,352 bytes, no extension, successful post-deploy inspection at deployment slot 522558160, the unchanged program/authority and cleanup of the temporary buffer signer. This completed wrapper run supersedes its earlier pre-upload DNS failure; the outcome of the separate direct CLI attempt is not needed to establish the current binary.

Independent read-only JSON-RPC verification checked Devnet genesis and fetched program plus ProgramData together at finalized context slot 522559996. TCAP `tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF` remains executable under the upgradeable BPF loader and binds ProgramData `GMZKt38kw1TcnqGJiefGjmGx1FVxwYEULSHosnB5nj1M`. Its decoded deployment slot is 522558160 and authority is `78AacdSEWquuus5QyU654C7Gjb6gFb8okLNb8v1hn5MX`. All 1,617,120 artifact bytes exactly match the corrected, previously tested TCAP artifact, SHA-256 `2c0aae8f332c084f737ef52ceea26686d37e061ab36729a96eea65dfbf2ce557`; the remaining 19,232 capacity bytes are zero. The allowlisted local result is retained in `protocol-test-runs/tcap-credit-stack-20261115/deployment-verification-522558160.json`. The assistant performed reads only and did not deploy or sign.

Local Receiver inspection still found `settlement-62e424aa6ebf25982c65e9b498507223` FAILED/version 262 with its saved signature and no nonexecution resolution. Its original funding remains CONFIRMED/version 5. The newer funded settlement `settlement-55d4dc891486b2e12c1f2a34d6412262` remains RECEIVED/version 1, with its own funding CONFIRMED/version 5. The existing read-only resolver preview could not reach `http://127.0.0.1:8010` (`ConnectError`), so current nonexecution evidence and lock release remain unverified. Deployment does not release that signed-attempt lock or repeat either deposit.

With the Receiver that owns this local store running, inspect the failed holder from the repository root in Windows PowerShell:

```powershell
.\.venv\Scripts\python.exe scripts/resolve-failed-settlement.py `
  --receiver-url http://127.0.0.1:8010 `
  --work-id settlement-62e424aa6ebf25982c65e9b498507223 `
  --expected-version 262 `
  --signature 5uiPZpHRaoxJfxnsnvjs3UCGGQMeWFx1zK8iyVBwxaHhigQKf1XHS1LeB3s8jRmKpN2DeRqVgudKVHjzbYNh19C6
```

Version 262 is the inspected local observation; a changed version requires fresh inspection. No `--execute` was used. Only a successful preview establishes eligibility for the separate user-controlled execution that records nonexecution and wakes eligible dependent work. Fresh private credit, complete epoch accounting and owner recovery remain separate checks. The internal guide/status and public TCAP capability boundary distinguish this verified deployment from those unperformed outcomes.

## External-route source retirement, November 22, 2026

The internal operator guide now records the disabled external admission boundary, removed hub/proof/payout/deployment helpers and removed nonexistent root integration-test alias. Native Solana operating contracts remain unchanged. SDK and retained EVM TypeScript builds, forced Cranker TypeScript compilation and local route/retry checks passed. The process-only regular-file stdin Node harness completed 169 checks with 165 passing, four existing matching-artifact skips, zero failures/errors and unchanged source inputs. The ordinary Windows pipe run's repeated serializer timeout remains a separate harness limitation. See the [bounded November 22 maintenance record](TSN-POSITIONING-20261122.md) for complete scope; no service, chain or Git write was performed.

The complete existing SDK test command `node --test tests/*.test.mjs` ran 113 tests, with 108 passing and five failing native TIN envelope/route/staging fixtures. Targeted reruns reproduce all five: the pre-issuance marker accesses an absent field, wrong-wallet recovery expects a different error, the route fixture fails current binding validation, and the stage serializer/creation builder lack current versioned commitments. Those native source and test files have no task diff; they were not altered to conceal this result. Browser SDK bundling and all five retained Solidity research sources compile, with no live service or deployment implication.

## TIN debit balance recovery and Node timing, November 26, 2026

Public Devnet RPC returned the reported debit finalized with `err: null` at slot 526500044. The receipt contains the TSNP debit instruction and two 582-character Memos. The rebuilt decoder recovered both 416-byte memo frames in sender and recipient order. The browser regression reproduced `Unknown encoding: base64url` with the old decoder and passed after the change. The SDK and XP browser builds passed, and all 39 focused XP and SDK tests passed, including synthetic history recovery for both owners. The running local XP served the rebuilt bundle on its next request. Recovery of the live owners' balances requires their wallet-authorized XP read.

For the same work, Receiver recorded 384.160 seconds from receipt to its `CONFIRMED` update. Cranker logs show 2.738 seconds from signed to confirmed and 1.819 seconds from confirmation to report acceptance. Receiver's public status has no intermediate timestamp for Node verification. A local synthetic debit with the pinned development artifacts took 291.736 seconds in the prover child, including pin checks and local verification. Two rechecks of that proof took 12.807 and 7.691 seconds. These measurements identify a costly local proof step but do not allocate the elapsed time of the Devnet payment.

The Node worker now reads the two routes concurrently and reports phase durations by work ID under `TSN_LOCAL_FLOW_LOGS`. The focused regression exercises both pending route reads, the unchanged transition and post-proof context check, and the five timing messages. The complete offline Node suite ran 186 checks, with 182 passing and four opt-in credit and epoch artifact checks skipped. The running Node has yet to be reloaded or measured with this change.

## Wallet funding freshness and reapproval, November 26, 2026

The operator guide now covers explicit reapproval of a still-ready intent when Node refuses first attachment with insufficient blockhash headroom. The [funding checkpoint](FUNDING-ISOLATION-20261125.md#pre-attachment-freshness-november-26-2026) records the correlated Devnet height and Receiver status, the offline checks, and the remaining live verification.

## TIP version 1 creation receipt recovery, November 28, 2026

The wallet deposit finalized on Devnet in slot 527222530 at 13:08:18 WAT, with 36 block heights remaining. Receiver records its funding as CONFIRMED at version 8 and the linked settlement as REJECTED at version 3 with no execution result. Node's rejection came from the TIP history loader before credit proving. [Funding and linked settlement](https://tsn-receiver-kappa.vercel.app/api/work-status/68c9a1aa-5b42-43ff-915f-c2ad2c1837e9) · [Finalized deposit block](https://explorer.solana.com/block/527222530?cluster=devnet)

The TSN gateway and OnFinality both returned a successful TIP append from the public shared history in slot 526517662 with numeric transaction version 1, the indexed first signature and slot, a top-level TIP append log and matching instruction layout. Node requested parsed receipts with maximum supported version 1. Its receipt parser admitted only legacy and numeric version 0. The repaired parser accepts version 1 and reports version and signature failures separately. Reconstruction still checks invocation, account layout, append order and the exact chain root and count.

A read-only rebuild first surfaced a second error, `TIP registry is truncated`. The oldest of the four committed TIP leaves uses the earlier V1 registry layout, with the policy commitment immediately after the ElGamal commitment. The historical program hashed lookup, key and policy with Poseidon3. The other three leaves use Poseidon5, including both scan coordinates. Recomputing all four leaves in order matched the confirmed Devnet root and count at context slot 527232428. The snapshot decoder now reconstructs the earlier leaf only from its exact stored layout. Active recipient verification still requires the current scan key and five-input leaf. [Earlier registry observation](../laboratory/experiments/EXP-20261102-hidden-head.md)

The first rebuild with both registry layouts then reached the same off-curve error reported by the November 28 debit after its route-loading phase and before witness preparation. A shared history leaf has nonzero, canonical scan coordinates that fail the curve equation. TIP's creation program requires canonical field elements for the stored leaf. A proof for a selected route separately requires a valid scan point. The snapshot loader now validates the stored scalars and exact root, and the selected-route checks still enforce curve and subgroup membership. The patched production snapshot function rebuilt all four leaves from public Devnet history in an empty temporary directory with publication disabled. Receiver marks the debit `REJECTED` and `safeToReplace: true`, with no result signature. [Debit status](https://tsn-receiver-kappa.vercel.app/api/work-status/1346213f-ec8d-47a6-a05e-f441d838d286)

The existing authenticated retry now admits the exact former parser error only under its version, original confirmed funding, settlement lineage and absence-of-execution checks. The operator preview read the existing settlement at version 3 and preserved funding version 8. The [operator guide](../RUN-YOUR-OWN-TSN.md#12-diagnose-failures-without-repeating-uncertain-payments) contains the service reload and exact-version retry steps. Settlement requeue, proof, broadcast and credit finalization through the updated services remain unverified.

The complete offline Node suite passed 186 of 190 checks with four opt-in proof checks skipped. TIP reconstruction tests cover mixed receipt versions, invalid signatures and versions, both registry layouts, an off-curve sibling, rejection of a noncanonical scalar and rejection of a changed historical leaf. Active lookup rejects the off-curve test route. Receiver typechecking and the focused authenticated retry test passed. The retry CLI passed seven offline checks, including dry-run version discovery and stale-version rejection. Documentation checks compiled three MDX pages and resolved 147 local links across eight edited pages.

## Settlement retry conflict and circuit cleanup, November 28, 2026

Two operator requeue attempts returned HTTP 409. A subsequent authenticated read found settlement version 3 still REJECTED for the exact old TIP parser reason, with neither lease, authorization nor execution result. The original funding remains CONFIRMED at version 8. The settlement ID, linked funding, payload commitment and payment ID satisfy the checked lineage fields. The original client discarded the server error code. It now displays exact allowlisted conflicts and masks other response details. Ten offline CLI tests cover the reason display and fallback. The earlier 409 causes remain unverified. [Operator continuation](../RUN-YOUR-OWN-TSN.md#12-diagnose-failures-without-repeating-uncertain-payments)

The local Node artifact settings resolve to the retained November 7 credit and epoch sets and the separate native debit set. Their pins and adapter-specific file hashes match. Read-only Devnet plans found enabled verifiers matching the retained credit, epoch and debit keys. The offline Node credit adapter generated and reverified a synthetic proof with the retained artifacts. This checks local proving and verifier identity. Live settlement after requeue remains pending.

Three circuit sources remain under `programs/gpru/circuits` for credit, epoch accounting and debit. The offline transfer experiment moved to `programs/gpru/research` with its source and local artifacts. Seven unreferenced compiler-output locations moved to ignored `research/local-builds`. The active debit helper scripts are visible to Git, and five generated bytecode files were removed. Review the [active circuit inventory](../../tsn-protocol/programs/gpru/README.md#active-circuits) alongside the Node artifact settings.

The relocated research suite passed 23 host tests, accepted six R1CS witnesses and rejected all 35 mutations. The archived owner round-trip requires its historical SDK build, so the root alias was removed. All seven debit tools passed syntax checks. Documentation validation compiled the edited MDX page and resolved 121 local links across nine documents.

## TIN exit proof and approval, November 28, 2026

The exit compile and witness commands in the [operator guide](../RUN-YOUR-OWN-TSN.md#tin-to-public-wallet-exit-development) built 163,454 constraints and verified the order of all 21 public inputs. The R1CS accepted witnesses for partial and full withdrawals and a fresh nonce against the successor root. The compiled witness generator rejected altered payout amount, altered destination commitment, an overspend and reuse of the spent nullifier.

The SDK build and five focused exit and debit approval tests passed. The guarded offline Node suite passed 188 tests and skipped four opt-in proof checks. The SDK and Node reconstructed the same synthetic signed review bytes. The test scope covers owner consent and circuit witnesses. The programs, funded reserve accounting, execution services and owner recovery for a finalized payout still require integration. No exit verifier has been enrolled for this circuit.

XP now provides separate TIN exit and wallet-to-wallet reviews. The XP session authorizes the review request, and a read-only RPC call checks the mint owner and decimals. Both paths return the exact base-unit amount and canonical recipient token account. The reply reports payout execution as unavailable. A wallet review requires a connected wallet, and the TIN review also requires its opened owner identity. The existing direct SPL transfer remains a separate XP action.

`node --test protocol-tests/ui/public-payout-review.test.mjs` passed six checks for exact amounts, destination derivation, both source types, invalid requests and a session change during a mint read. A mocked DOM smoke check exercised both panels, including cancellation after editing and clearing results on wallet switch. Live XP startup and payout execution were outside these offline checks.

The SDK exports `reviewTinExitV1` and `sendTinExitV1`. XP uses the browser review export and returns the mint's actual token program so the SDK can independently derive the destination. The send method requires matching readiness from an authenticated executor before calling the local opening loader or requesting a payment signature. Uncertain submission preserves the exact body for the same executor and work ID.

The SDK and browser builds passed. `node --test tsn-protocol/sdks/tsn-sdk/tests/tin-exit*.test.mjs protocol-tests/ui/public-payout-review.test.mjs` passed all 11 checks. A mocked HTTP reply exercised the built browser review export. An in-memory executor exercised one signed submission and same-body retry. The native payout programs and services are still pending.

## Atomic TIN exit program, December 2, 2026

TCAP and TSNP now declare the native payout instruction. Governance and Mother approve the reserve reconciliation before an asset can execute the new path. The program debits native reserve backing, transfers the proven amount to the recipient token account and updates the shared TIN root in one transaction. Open-epoch payouts reduce the amount later reclassified as settled. [Operator requirements](../RUN-YOUR-OWN-TSN.md#tin-to-public-wallet-exit-development)

The TCAP host suite passed 51 of 52 tests, including all six new payout and backing tests. The unchanged funding vector fails against the current program ID because its expected hash was generated for the historical ID. The focused GPRU and Node suites passed 3 and 15 tests respectively. A compiled-program payout with a matching Groth16 proof and a live transfer remain unverified. XP remains review-only pending the executor and finalized owner-history integration.

## Proof reverification without generation artifacts, December 2, 2026

The Node's credit, debit and epoch adapters reverify serialized proofs using the existing circuit source, verification key and pinned metadata. Only generation requires the R1CS, witness WASM, proving key and WASM memory setting. The on-chain verifier and expected public statement checks still apply. [Artifact settings](../RUN-YOUR-OWN-TSN.md#8-persist-node-artifact-settings-and-witness-state)

The opt-in credit and epoch tests generated and reverified real synthetic Groth16 proofs with generation paths absent during reverification. A separate debit adapter check verified the existing public synthetic proof fixture under the same restriction and rejected a malformed proof. Four credit binding checks, the resource helper test, edited JavaScript syntax checks and the Node operator MDX compile passed. These checks did not exercise live services or chain execution.

## Native C++ witness correctness, December 5, 2026

Circom 2.1.9 generated byte-for-byte matches to the retained credit, epoch, debit and exit R1CS artifacts. The four calculators were relinked with GNU ld's `-z noexecstack` option, and `readelf -W -l` reported one `GNU_STACK` marked `RW` for each. The [local builder](../../tsn-protocol/services/tsn-gpru-prover/tools/build-native-witness.sh) uses and checks this linker setting.

The Intel i7-3520M exposed neither BMI2 nor ADX in WSL. The Linux kernel recorded fault bytes `c4 e2 a3 f6 01`, which disassemble to `mulx` in `Fr_rawMMul`. In the same credit fixture, native execution and QEMU 8.2.2 runs with either BMI2 or ADX disabled returned 132. The QEMU run with both features available produced a byte-identical witness. QEMU was extracted to an isolated temporary directory for correctness checks.

With SnarkJS 0.7.6 as the WASM reference, credit, 2-, 32- and 64-credit epochs, and partial, full and fresh-nonce exit produced byte-identical witnesses. The original debit runtime aborted on all six valid fixtures, while their WASM witnesses passed R1CS validation. The generated C++ loader allocated ten definitions per I/O record, but two debit records exceeded ten and the largest contained 31. Allocating the actual count in a temporary generated copy produced byte-identical debit witnesses for all six inputs. The repository builder still requires a reviewed debit loader correction before these calculators can handle private input.

Both exit engines reached the expected assertion for changed amount, changed destination, overspend and reused nullifier. No native witness was written. In all four cases QEMU reported an internal SIGSEGV after the C++ assertion, leaving clean rejection on native hardware unverified. The local evidence index records the exact input files, process diagnostics, binary hashes and witness outputs. No performance measurements were made.

## Repository-native witness builder follow-up, December 5, 2026

The independent GPRU Prover Service builder writes to `build/native-witness/` under the service directory. Each build has a workflow name and a UTC timestamp, with a separate output directory per circuit. The builder records the compiler, circuit inputs and output hashes and writes a `COMPLETE` marker after every selected calculator passes the R1CS and `GNU_STACK` checks. [Operator procedure](../RUN-YOUR-OWN-TSN.md#native-c-witness-calculators)

The Circom 2.1.9 C++ generator reads each template's serialized I/O count into `p.len` and copies that many entries into a heap array with a hard-coded capacity of ten. Reading the retained debit data shows that templates 256 and 259 each have 31 entries, so the original runtime writes past the allocated table. The [repository patch](../../tsn-protocol/services/tsn-gpru-prover/tools/circom-2.1.9-io-def-count.patch) allocates `p.len` entries and checks for allocation failure. The builder applies it with zero fuzz after checking the generated R1CS. The correction is confined to the generated C++ loader and preserves the data file format, circuit, public-input ordering and proof ABI. All six synthetic debit fixtures produced byte-identical 8,372,972-byte WTNS files against the retained SnarkJS 0.7.6 WASM outputs using the repository-patched calculator.

A C++ control containing only `assert(false)` terminated with SIGABRT on the host and triggered the same internal SIGSEGV at address `0x20` under QEMU 8.2.2 as the exit calculator. The control isolates the observed post-assertion fault to the emulated runtime. Clean native calculator rejection remains unverified because the available host lacks BMI2 and ADX.

The completed workspace build is `credit-debit-epoch-exit-20261205T121453Z`. The four regenerated R1CS files matched the retained baselines byte for byte, and the four SHA-256 manifests matched the independently generated R1CS, symbols, data files and corresponding hardened binaries. A separate epoch-only build also reproduced all four epoch hashes using the workflow-based directory naming. Each completed calculator had exactly one `GNU_STACK` program header marked `RW`.

The build's local `verification/` directory preserves the six new debit comparison logs, the independent artifact hashes, the assertion control and the retained credit, epoch and exit results. The retained byte-identical calculators matched WASM for one funded-note credit, 2-, 32- and 64-credit epochs, and partial, full and fresh-nonce exits. Changed amount, changed destination, overspending and a reused nullifier reached the matching WASM rejection points with no witness output. Prover Service integration remains separate, with native exit rejection on compatible hardware still open.

## Standalone GPRU Prover Service foundation, December 5, 2026

The independent Rust service now has an authenticated job interface, a persistent attempt ledger, a four-workflow artifact registry and an isolated subprocess pipeline. The Node-approved public-input vector is checked both in the native WTNS and in the prover output. The service preserves the existing Solana proof encoding. The Rust epoch adapter reproduced the retained two-credit fixture from credit openings and its ordered transcript. A retained development configuration passed startup artifact validation for credit, debit, epoch and the exit witness calculator. [Service sources and configuration](../../tsn-protocol/services/tsn-gpru-prover/README.md)

The portable x86-64 Rapidsnark build used v0.0.8 at `2921b0eb33369f4d329a6902e97959246b802e6c` and linked a non-executable GNU stack. The native Rapidsnark process generated synthetic credit, debit and epoch proofs from the retained WTNS and development keys. The Rust encoder preserved 13, 26 and 5 public inputs respectively. Each existing Node verification adapter accepted the serialized proof using its pinned verification key and rejected a reordered input vector. The verification-only runs had no proving key, R1CS or WASM settings. [Rapidsnark builder](../../tsn-protocol/services/tsn-gpru-prover/tools/build-rapidsnark.sh)

The Rust test suite passed 14 checks on Windows and 15 on Linux, with the artifact-registry check and three real-proof reverification runs exercised separately. The Linux process integration test used test executables. The installed CPU lacks BMI2 and ADX, so the service-to-native-calculator path still requires a compatible host. The credit and debit application preparation ports, Receiver and Node cutover, and Cloudflare integration remain pending. Exit proving remains gated on its own keys and execution path.

## Application proving integration, December 5, 2026

The opt-in Node adapter approves the ordered public statement and Memo commitments for a specific Receiver work version. The Rust Prover resolves the note or opening, verifies the selected snapshots, prepares the witness and Memos, and runs the proving pipeline. Node checks the returned proof with its existing verifier, reads the current chain context and rechecks its Receiver lease before requesting publication. The same root-indexed directory supplies the chain-selected TCAP snapshot, while Node keeps synchronizing public TIP and funding history. The existing Mother epoch authorization still reconstructs the private epoch opening journal. [Test configuration](../RUN-YOUR-OWN-TSN.md#standalone-gpru-prover-service-development)

The Windows Rust suite passed 22 checks with two artifact-dependent skips. The WSL Rust suite passed 23 checks with five artifact-dependent skips. The Linux subprocess test verified timeout handling and scratch cleanup. The application API test covered signed preparation replay, changed statements, interrupted work and publication before completion. The final Node offline run passed 197 checks with four skips. An intermediate run hit the existing Cranker fixture's 60-second subprocess timeout during concurrent builds. All nine new transport and dispatch checks passed, covering duplicate requests, bounded retries, failed and timed-out jobs, response substitution, and loss of the Receiver lease.

Separate WSL tests used production-shaped synthetic funding, signed debit consent and protected epoch openings. The real Circom WASM calculators produced witnesses for the 13-, 26- and 5-input statements. Pinned Rapidsnark generated all three proofs and the existing Node verification scripts accepted them and rejected reordered public inputs. The first credit run caught decimal public-input encoding at admission. Credit now stages canonical hex while passing decimal fields to Circom, and the focused proof rerun passed. No native calculator timing was measured. The host lacks BMI2 and ADX. A Receiver-to-Prover settlement run with real work, native witness execution, finalized chain acceptance and owner recovery remain unverified. Exit proving remains unavailable pending the matching key artifacts and executor.

The credit proof establishes membership under the approved TIP root. The specific recipient stays private. Local integration trusts the Prover to select the intended route and construct the encrypted recovery record.

### Changed files

- Updates under `tsn-protocol/services/tsn-gpru-prover` include `Cargo.toml`, `Cargo.lock`, `README.md`, `src/api.rs`, `src/engine.rs`, `src/main.rs`, `src/preparation.rs`, `src/preparation/epoch.rs`, `src/preparation/application.rs`, and `src/preparation/application/{credit,crypto,debit,memo,state}.rs`.
- Updates under `tsn-protocol/services/tsn-node` include `settlement/proving/README.md`, `settlement/proving/remote/{__init__,check_job,check_preparation,contract,credit_statement,debit_statement,epoch_statement,get_or_prepare,prepare_request,prove_remote_credit,prove_remote_debit,prove_remote_epoch,request_json,request_retry,route_facts,run_prover,verified_credit,verified_debit,verified_epoch}.py`, and `verification/work/{verify_receiver_work,verify_remote_prover_work,recheck_remote_work}.py`.
- The Node test additions are `tests/test_remote_prover.py`, `tests/test_remote_prover_work.py`, `tests/cases/remote_prover/{__init__,failed,handle_request,lost_lease,recheck_work,recovery,setup,timeout,verify_proof,verify_statement,wrong_proof,wrong_version}.py` and `tests/cases/remote_prover_work/{__init__,attempt_proving,default_preparer,outage,setup,stale_work}.py`.
- Internal operating instructions and evidence appear in `docs/RUN-YOUR-OWN-TSN.md` and this record.

## TIN exit application proving, December 5, 2026

The retained native exit calculator and R1CS were reused. The exit R1CS contains 21 public inputs and has SHA-256 `800244ab56875e5032cb0a20a35d179b908e177165b5634b1574cd660c32796f`. The existing Powers of Tau transcript and the new exit-specific development contribution both passed SnarkJS verification. The ignored development directory `build/native-tin-exit/dev/exit-91r4AX/` contains a 21-input Groth16 proving key, verification key with 22 IC points, and metadata. The metadata SHA-256 is `1a5c78cb8aa12e866ed7f4a1ddbdefbc76bcb27e4cbfe38df4557cfb11e22386`. This key set is for offline development. [Setup helper](../../tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/tools/setup-dev.mjs)

Rust now takes the SDK's exact signed exit context and Node-authenticated facts, checks the canonical associated token account and sender opening, and stages the successor root, nullifier, encrypted Memo and ordered public statement. The sealed preparation expires within the owner approval window. The Rust registry admits only matching pinned exit artifacts for an exit proof job, and the Node verification-only helper binds the supplied proof and full key to the authenticated exit verifier account. The default development registry still omits exit keys. [Rust preparation](../../tsn-protocol/services/tsn-gpru-prover/src/preparation/application/exit.rs) · [Node verification helper](../../tsn-protocol/services/tsn-node/settlement/exit/verify_proof.py)

Rust passed 26 Windows checks and 27 WSL checks. Focused checks covered the existing signed approval vector, partial and full exits, destination changes, overspending, incorrect opening, replay, and the compact Memo format. The SDK exit suite passed five tests. The focused Node suite passed four tests, including verification account and IPC checks with controlled child output. The full Node offline rerun passed 202 checks with four existing artifact skips. An earlier run timed out in the existing Cranker transport fixture, which passed both in isolation and in the final rerun. These checks use synthetic data. The retained native calculator parity remains separate evidence. The current WSL CPU lacks BMI2 and ADX.

The proof test used the retained Circom WASM calculator to generate WTNS from a Rust-prepared, SDK-shaped signed partial exit. Rapidsnark v0.0.8 generated a proof with the new exit-specific key. The existing JavaScript Node verifier accepted the serialized proof using its verification-only configuration. It rejected swapped public roots and separate changes to the public payout amount and destination commitment. The test used synthetic signed data and the development key set. [Proof test](../../tsn-protocol/services/tsn-gpru-prover/src/preparation/application.rs)

Live settlement needs an authenticated Node executor that resolves current chain context and independently approves the public statement; Receiver ingress with encrypted requests, shared-root leases, signed checkpoints and finalized receipt reconciliation; Cranker execution and Mother inspection of the exact `tin_exit_v1` instruction and following Memo; and SDK finalized exit receipt and owner-Memo recovery. It also needs a reviewed key set and verifier enrollment plus compatible native hardware, reconciled backing, governance enablement, and a canonical destination account. These preparations do not establish an on-chain payout. [Operating steps](../RUN-YOUR-OWN-TSN.md#tin-to-public-wallet-exit-development)
