# Build and operate your own TSN

**Status: EXPERIMENTAL first-release v1 procedure, naming reviewed 2026-11-14.** The current source removes sealed funding pools and two-depositor release scheduling. The [November 8 record](laboratory/experiments/EXP-20261108-remove-funding-pools.md) separates offline checks from unperformed program deployment, in-place funding-root migration and live payment/accounting. November 7 key/deposit/pool observations and November 5 amount-public receipts remain historical evidence for their own contracts.

**Publication scope: INTERNAL development guide.** Keep this procedure in docs/ while TSN is under construction. Community documentation and the tsn-protocol subtree must not publish or promote this guide until the user explicitly requests its release.

## 1. Choose the deployment you intend to operate

The framework consists of TIP identity registration, TSNP authorization, TCAP reserve/shared-state accounting, GPRU proof verification, Receiver coordination, Node verification/proving, Cranker execution and SDK/application code. The [architecture map](laboratory/architecture-map.md) and [credit ABI](laboratory/credit-abi.md) define their contracts. A team can build these components from source; the repository's [MIT license](../LICENSE) requires retaining its copyright and license notice. Review the separate licenses of dependencies before redistributing them.

Running your own Receiver, Node, Cranker and app against the existing TrustLink Devnet IDs uses the existing chain state and governed authorities. It does not create an independent settlement network or grant control of Mother/governance keys. Creating a separate deployment requires changing program bindings, deploying new programs and initializing new state under your team's authorities. The supplied helpers are Devnet-specific and several bind fixed TrustLink IDs; changing one `.env` variable is insufficient.

The reference IDs are:

```text
TIP   TinseNnU588NkmRZBe4ADJbxqrqQma92678UFP6VuwT
TSNP  TSN31jddtsmUg4D5aEdhY31nwB1e53VJJg9X8NoRP8V
TCAP  tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF
GPRU  6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR
```

For a separate deployment, establish a manifest containing cluster/genesis hash, all four new program public keys, upgrade authorities, Mother authority, TCAP governance/registry authorities, service URLs, asset registrations and artifact hashes. Keep private keypairs outside published records. Reconcile each ID in Rust declarations/CPI constraints, `Anchor.toml`, SDK defaults/account derivations, Node/Receiver/Cranker configuration, setup scripts and application bundles. In particular, inspect `scripts/hidden-head-setup.mjs`, `scripts/network/common.mjs`, TCAP's `scripts/devnet-initialize.mjs`, the deploy wrappers and SDK `contracts.ts`/`tcap-gpru-credit.ts`. Existing ID-update helpers cover only parts of this work; review their changes rather than treating them as a complete network reconfiguration tool.

The remaining commands describe the reference Devnet layout. Apply them to new IDs only after those bindings are changed and tested. Preserve existing keys and settled state when upgrading the reference deployment; fresh-network initialization is a different operation.

## 2. Prepare the checkout and tools

Obtain a reviewed copy from the approved project sources and inspect actual Git boundaries. The [repository security controls](REPOSITORY-SECURITY.md) disable automatic Git imports/writes, third-repository submodule updates and install lifecycle scripts. On a new copy, review and apply `node scripts/repo-security.mjs harden`, then run `npm run security:check`; Git settings are checkout-local and do not appear automatically after cloning. Use separate Windows and WSL native dependency installations. Do not reuse a Linux native library in Windows Python.

Use a recent Node runtime supporting `--env-file-if-exists` and the Receiver's type-stripping test command; Node 18 as declared by the root package is not a sufficient description of every service command. Install Python and create a virtual environment. Install Rust/Cargo on the host that runs Python, plus the Solana/SBF and Anchor toolchains in the supported WSL deployment environment. The supplied operator deployment detected Rust 1.94.0, Solana/SBF 1.18.26 and Anchor 0.30.1; this is bounded evidence, not a compatibility promise for arbitrary versions.

Receiver's directory-local `git:commit:push:all` publishes only that package to `bigdreamsweb3/tsn-receiver` on `main`, matching its manifest. RPC gateway's equivalent command publishes only its package to `bigdreamsweb3/tsn-rpc-gateway`, using its own separate publication metadata. In a nested checkout it keeps separate publication metadata and preserves the enclosing branch/index; its first snapshot uses existing Receiver `main` as parent and mirrors the local directory, including deletions. Its `git:pull:all` fetches tracking metadata without applying source changes. Review the [repository procedure](REPOSITORY-SECURITY.md) before publication; protocol publication still uses the protocol package's own command. This affects source publication only and requires no service reload, installation or chain operation.

From the repository root in PowerShell, install the local package dependencies in order:

```powershell
npm ci --ignore-scripts
npm --prefix tsn-protocol/programs/tcap/tcap-sdk ci --ignore-scripts
npm --prefix tsn-protocol/sdks/tsn-sdk ci --ignore-scripts
npm run tsn:sdk:build
npm --prefix tsn-protocol/sdks/tsn-cranker-sdk ci --ignore-scripts
npm run tsn:cranker-sdk:build
npm --prefix tsn-protocol/services/tsn-receiver ci --ignore-scripts
npm --prefix tsn-protocol/services/tsn-rpc-gateway ci --ignore-scripts
npm --prefix tsn-protocol/services/tsn-cranker-op-daemon ci --ignore-scripts
python -m venv .venv
```

Use `npm install --ignore-scripts` only after an intentional manifest/lockfile change or for a genuinely unlocked package. All dependency-bearing source roots now have locks, including TCAP SDK's TypeScript 6.0.3. The policies suppress dependency lifecycle and automatic npm pre/post scripts; named scripts still execute. Frontend/backend `prebuild` must be reviewed and explicitly invoked when building those apps. Native tools such as esbuild or sharp may need an individually reviewed package-specific rebuild in isolation; never disable the policy globally to make a build pass. A missing compiler launcher or local dependency must be repaired before proceeding; do not treat stale `dist` as a successful build. The SDK clears its generated `dist` and forces compilation; rebuild its browser bundle with `npm run tsn:sdk:browser:build`. Clean-machine installation/build under these defaults remains unverified.

Python setup is incomplete as a secure fresh-install workflow: `requirements.txt` uses minimum-version ranges and has no complete reviewed pins/hashes lock. Automatic mempool, Windows setup and WSL migration helpers now fail before installation/copying. Preserve current environments; resolve and review platform-specific wheels and their complete transitive hashes in isolation before installing new Python dependencies. Direct pip commands and the existing Docker build remain outside those guards. No new Python lock or verified clean install is claimed. The [November 16 record](references/REPO-SECURITY-20261116.md) separates applied controls from these missing checks.

PowerShell uses backticks for multiline commands, Windows paths and `Set-Location`. WSL Bash uses backslashes, `/mnt/c/...` paths and `cd`. Do not paste PowerShell syntax into a prompt such as `bigdream@...:$`.

## 3. Provision authority and service keys

Create dedicated keypairs for program deployment, TCAP governance, Mother authority and each Cranker operator. Fund the Devnet payers. Cranker needs SOL for the TCAP deposit fee, the permanent permit receipt rent and the later settlement fee. The source wallet holds the deposit asset and pays for its SPL allowance if needed.

Provision the following service material in private `.env` files or the deployment secret manager:

- Node and Receiver share `TSN_RECEIVER_NODE_API_KEY` for authenticated work/state/relay operations.
- Node holds `TSN_NODE_VERIFICATION_SIGNING_KEY`, a dedicated Ed25519 seed. Receiver and Cranker hold only its matching `TSN_NODE_VERIFICATION_PUBLIC_KEY`.
- Receiver holds `TSN_RECEIVER_NODE_PAYLOAD_KEY` for restricted encrypted ingress storage. Its authenticated Node work endpoint releases the permitted private payload to Node.
- Node holds the stable `TINS_LOOKUP_SECRET`, threshold nonce signer, settlement authorization signer and any route-attestation signer required by the chosen identity/route APIs. Changing lookup material can prevent resolving existing TINs; key rotation requires reviewing the corresponding verifier pins and data contract.
- Node holds `TSN_MOTHER_AUTHORITY_KEYPAIR_PATH`, pointing to the Solana keypair matching on-chain Mother authority. This is separate from its verification seed. Cranker holds its own `KEYPAIR_PATH`/`TSN_CRANKER_KEYPAIR_PATH` and no Mother key.

Generate keys on the operator machine, store private values directly in protected configuration and distribute public pins to their verifiers. [Node key provisioning](TSN-NODE-KEYS.md) and the service `.env.example` files provide formats; check the active handler before enabling settings for retained epoch or cross-chain features. `npm run tsn:node:keys` writes threshold/route-attestation keys into Node `.env` only when both are unconfigured; it does not provision every key listed above.

## 4. Build and deploy the four programs

Run `npm run deploy:doctor`, then `npm run programs:devnet:deploy:all` from the repository root. The Windows tasks forward to Ubuntu for the current-format sBPF v3 build and use `anchor deploy` with the selected Agave 4 CLI and existing program keypair. [Devnet toolchain and build commands](DEVNET-BUILD-DEPLOY.md#current-devnet-upgrades)

Review each program's `Anchor.toml`, existing program keypair, RPC and authorized upgrade wallet. For a first deployment, reconcile the intended Program ID and its matching keypair with source before building. Use the existing Program IDs and upgrade authority for reference upgrades. Review the [upgrade commands and buffer handling](DEVNET-BUILD-DEPLOY.md#upgrade-from-the-v3-artifacts) before sending transactions.

The all-program task reports each upload in the same terminal as Anchor. The staged count and percentage measure matching nonzero ELF bytes from confirmed buffer reads. Once the wrapper reports an exact match, wait for Anchor's upgrade result before inspecting the deployed program. [Buffer progress and retry handling](DEVNET-BUILD-DEPLOY.md#upgrade-from-the-v3-artifacts)

After each deploy, inspect Program ID, loader owner, ProgramData, upgrade authority, deployment slot and data capacity. Preserve source/build hashes and compare deployed bytes where possible. A slot change alone is weaker evidence than a binary comparison, and neither initializes protocol accounts or proves a payment. Reconcile uncertain CLI results before repeating an upgrade.

### Existing deployments moving to the V1 instruction names

Before upgrading, drain old-selector submissions or reconcile their original signatures. Preserve confirmed TCAP funding, credit openings and signed Receiver checkpoints. Unsigned settlement work can be verified again under a fresh lease. For an old wallet-signed deposit, resolve its original wire and receipt before requesting a new approval.

Upgrade GPRU, TCAP and TSNP together in that order in a maintenance window. Use their individual WSL aliases in the [v3 upgrade procedure](DEVNET-BUILD-DEPLOY.md#one-click-commands).

Verify all three deployed binaries before allowing new work. Publish the matching Receiver, reload Node and Cranker, and rebuild/reload SDK consumers including XP. Then confirm a new funding and credit pair and check owner recovery against both new and prior receipts. The renamed instructions use new eight-byte selectors with the existing account layouts, PDA seeds and verifier keys, so this upgrade requires no reinitialization or rekeying. The [transaction map](laboratory/cranker-transaction-map.md#tsn-v1-payment-instructions) records the selectors for receipt inspection and IDL publication.

## 5. Initialize TIP, Mother and TCAP

These steps submit transactions. The deployment owner performs them with the intended authorities after verifying program IDs and cluster. Do not run them as ordinary service startup commands.

Initialize TIP's global state once, from a configured WSL prompt:

```bash
npm run tin:init-global -- "$TINS_PROGRAM_ID" "$SOLANA_WALLET" 100000000
```

Set `TINS_PROGRAM_ID` to the manifest value first. The helper derives `global-state`, uses instruction tag 0 and returns without sending if the account exists. Inspect an existing account's owner/version separately; presence alone is not a migration. Current program initialization creates global version 3. The append-only TIP route root is created during the first valid direct/staged TIN registration, not by an invented separate root-init command.

Initialize Mother Escrow with the Mother authority keypair. The operator wrapper reads its package `.env` and `.env.local`; its `KEYPAIR_PATH` selects the signer even for `mother:init`. Configure it deliberately for this one-time step, then restore the Cranker operator key before registration. The CLI currently uses `sha256("tsn-dev-seed")`, seven-hour epochs and a 30-second lease default; independent deployments requiring different values must change the inspected CLI/SDK inputs rather than invent environment overrides.

```bash
npm run tsn:mother:init
npm run tcap:init:devnet
```

TCAP initialization creates global config, asset registry and commitment root under the configured payer/governance and TSNP binding. Its helper gives the `Anchor.toml` RPC priority over shell RPC values. On a freshly missing root, it creates the zero/paused root; use the separate activation step below to install the canonical empty state. On an existing sequence-zero zero root, the helper can activate it. It refuses to silently unpause established state. Mother/config layout migration commands apply only to an inspected old layout, not every new installation.

Register a supported asset after TCAP exists. For the reference six-decimal Devnet USDC profile:

```bash
npm run network:status -- --mint=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU
npm run network:init-asset -- --mint=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU --governance-keypair=/path/to/governance.json
# After reviewing its simulation/plan:
npm run network:init-asset -- --mint=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU --governance-keypair=/path/to/governance.json --confirm
```

The helper registers policy, approves risk, initializes reserve/vault, activates the asset and enables deposits. It requires six decimals and uses a reference `standard-public` policy profile; it is not a universal token registration procedure. Inspect TCAP's `tcap-asset-admin.mjs` for other governed profiles. Verify mint/token program, registry entry, policy accounts, reserve authority, vault, decimals, active/approved/unpaused state and deposit permission. The sender needs that mint in an owned token account and Devnet SOL for its fee. Disabled withdrawals alone do not prohibit native credit.

## 6. Compile the circuit and provision matching prover artifacts

Generate one matching artifact set for the selected circuit and preserve it. The development setup is a single-machine ceremony and is unsuitable for production funds. A production ceremony and independent circuit/security review remain separate work.

From PowerShell at the root:

```powershell
npm run gpru:circuit:install
New-Item -ItemType Directory -Force tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1
npm run gpru:circuit:compile
npm run gpru:circuit:info
npm run gpru:prover:setup:dev
npm run gpru:prover:export:dev
```

Default outputs are `build/hidden_head_v1/main.r1cs`, `main_js/main.wasm`, and `dev/hidden_head_dev_only.zkey`, `verification_key.json`, `dev-setup.json`, `verifier-init-args.json`. The scripts pin circom2 0.2.19, circomlib 2.0.5 and snarkjs 0.7.6. Setup verifies Powers of Tau and the zkey against the R1CS, exports the VK and records hashes. It refuses to overwrite an existing development setup. Do not regenerate a key simply to retry an interrupted verifier upload.

Copy the matching runtime artifacts into a stable protected location outside Temp if needed. Preserve the metadata, source/hash agreement and relative directory structure. Changing a WASM/zkey/VK file independently invalidates the set. The private-amount replacement keeps thirteen inputs but changes the circuit, so earlier thirteen-input keys are also incompatible. The current VK has thirteen public inputs and fourteen IC points; old twelve-input artifacts cannot prove the funded-note statement. See [artifact contracts](GROTH16-PROVER-AND-KEY-ARTIFACTS.md).

Build the native cryptography library in the environment that runs Node Python. For Windows PowerShell:

```powershell
cargo build --locked --release `
  --manifest-path tsn-protocol/programs/gpru/Cargo.toml `
  --target-dir tsn-protocol/programs/gpru/target/node-native-funded-note
```

This produces `release/tsn_gpru_proof_contract.dll`. Linux Python requires `libtsn_gpru_proof_contract.so`; macOS requires the `.dylib`. The SBF deployment `.so` is a different build target. The funded-leaf calculation needs Poseidon arity four, and the current adapter supports arities one through five. Anchor host-build warnings are distinct from a failed compilation; require the final release result and a native smoke test.

### Native C++ witness calculators

From the repository root in Ubuntu WSL or Linux, use Circom 2.1.9, the lockfile-pinned circomlib installation, a C++ compiler, GNU Make, NASM, GNU `patch`, `readelf` and the GMP and nlohmann JSON development headers. The script accepts a Circom binary from `PATH` or the path in `GPRU_CIRCOM`. Set `GPRU_CIRCOM_SHA256` to enforce a reviewed binary hash. [Native witness builder](../tsn-protocol/services/tsn-gpru-prover/tools/build-native-witness.sh)

```bash
bash tsn-protocol/services/tsn-gpru-prover/tools/build-native-witness.sh
```

The builder writes to `tsn-protocol/services/tsn-gpru-prover/build/native-witness/`. A full build directory is named `credit-debit-epoch-exit-<UTC timestamp>`. A single-calculator build uses `credit`, `debit`, `epoch` or `exit` as its prefix. Pass `hidden_head_v1`, `hidden_head_tin_debit_v1`, `tcap_epoch_v1` or `hidden_head_tin_exit_v1` to select a circuit, or omit the selector to build all four into their own subdirectories. Use a build with a `COMPLETE` marker and keep each `main_c_cpp/main_c` with its sibling `main_c.dat`. Rebuilds preserve previous output directories.

The builder compares the generated R1CS files byte for byte with the retained artifacts. For debit, it applies the repository's Circom 2.1.9 loader patch to generated C++ so each I/O definition table uses its serialized entry count. It links each calculator with `-z noexecstack` and checks for a non-executable ELF `GNU_STACK`. The run records tool versions and hashes in `BUILD-INFO.txt` and installed circuit dependency hashes in `CIRCOMLIB.sha256`. Each circuit directory records source and baseline hashes in `INPUTS.sha256` and output hashes in `SHA256SUMS`. Run `sha256sum -c SHA256SUMS` from a circuit output directory to check its artifacts. To check reproducibility, repeat the build using the same pinned Linux toolchain, headers and libraries, then compare each circuit's `SHA256SUMS` across runs.

The x86-64 calculators require BMI2 and ADX at runtime. Check the target CPU before running them, even when compilation succeeds. QEMU user-mode emulation can exercise synthetic correctness on an older CPU. Measure performance on compatible native hardware. Proof generation, service integration and live exit activation have separate verification requirements.

### Standalone GPRU Prover Service development

From the repository root in Linux or Ubuntu WSL, build the pinned standalone Rapidsnark executable with `bash tsn-protocol/services/tsn-gpru-prover/tools/build-rapidsnark.sh`. The builder verifies the source archives, builds the portable x86-64 profile and records the corresponding source, build tools and executable hashes in a new `build/rapidsnark/` directory. The executable and the four Circom calculators have separate CPU requirements. Use the complete build directories and pin the exact executable and circuit/key metadata in the Rust service registry. The checkout includes a retained development configuration and an authenticated loopback fixture interface. [Service configuration and tests](../tsn-protocol/services/tsn-gpru-prover/README.md) · [Rapidsnark notices](../tsn-protocol/services/tsn-gpru-prover/tools/rapidsnark-NOTICE.md)

For an isolated application integration test, point the test Node's `GPRU_HIDDEN_HEAD_WITNESS_DIR` and the test Prover's `GPRU_PROVER_SNAPSHOT_DIR` to the same protected snapshot directory. Include the TCAP snapshot selected by the test's predecessor root and the credit openings required by any test epoch. Node synchronizes the public TIP and funding trees from authenticated chain observations. Supply the same `GPRU_PROVER_REQUESTER` and `GPRU_PROVER_AUTH_KEY_HEX` to the two processes and set `TSN_GPRU_REMOTE_PROVER_URL=http://127.0.0.1:8170` on the test Node. The test Prover uses a separate persistent `GPRU_PROVER_STATE_DIR` and `GPRU_PROVER_PREPARATION_KEY_HEX`. Retain both across restarts, keep private state outside version control, and leave `GPRU_PROVER_FIXTURE_DIR` unset for this test. Native checks require Linux x86-64 with BMI2 and ADX. Keep the existing settlement operator configuration and artifacts in place pending local integration on compatible hardware. [Application API and job recovery](../tsn-protocol/services/tsn-gpru-prover/README.md#configuration-and-contract)

The fixture interface covers proof compatibility and the Rust epoch witness preparation adapter. It has no settlement cutover. The TSN Node continues its existing runtime workflow until dedicated preparation, integration and recovery checks pass. The service reports exit proof generation as unavailable until the matching exit keys and execution path exist.

## 7. Initialize the funding root and enroll the verifier

First inspect the actual state:

```bash
node scripts/hidden-head-setup.mjs status --rpc https://api.devnet.solana.com


# node --dns-result-order=ipv4first --no-network-family-autoselection scripts/hidden-head-setup.mjs status --rpc https://api.devnet.solana.com
```

TCAP governance initializes the new global funded-note root once. Existing 1,081-byte V1 and 6,209-byte V2 roots require the one-time same-PDA migration to the 10,306-byte V3 layout after a compatible TCAP program is deployed. The migration preserves root/count/frontier and authenticated V2 root history, fills the rent shortfall, and marks unavailable historical leaves with `legacy_tail`; a V1 account seeds only its current root. Inspect the migration plan first; it defaults to read-only and reports the source layout, target size and rent shortfall:

```bash
node scripts/hidden-head-setup.mjs migrate-funding-root --rpc https://api.devnet.solana.com --wallet /path/to/governance.json


# node --dns-result-order=ipv4first --no-network-family-autoselection scripts/hidden-head-setup.mjs migrate-funding-root --rpc https://api.devnet.solana.com --wallet ~/.config/solana/id.json --send
```

Only append `--send` after governance reviews that plan and confirms the compatible program is active. Do not use initialization to replace an existing root. Mother authority initializes a missing V2 verifier or explicitly migrates an existing V1 verifier. Review the verifier plan without `--send` first; append `--send` only when executing that reviewed operation:

```bash
node scripts/hidden-head-setup.mjs init-funding-root --rpc https://api.devnet.solana.com --wallet /path/to/governance.json
node scripts/hidden-head-setup.mjs init-verifier --rpc https://api.devnet.solana.com --wallet /path/to/mother.json --args /path/to/dev/verifier-init-args.json
```

For an existing V1 verifier, use `migrate-verifier` to reallocate the same PDA from 1,388 to 1,452 bytes. For an existing V2 verifier carrying the old amount-public circuit, use explicit `rekey-verifier` with the new matching initializer arguments. Both disable, upload fourteen points and enable the exact key; a matching disabled upload can resume. Preserve existing TCAP roots, balances and nullifiers. These operations require Mother authority and matching upgraded programs; version numbers alone do not prove key compatibility.

Activate a fresh TCAP state root only when it is paused at sequence zero:

```bash
node scripts/hidden-head-setup.mjs activate-root --rpc https://api.devnet.solana.com --wallet /path/to/governance.json
```

Review then execute with `--send`. Preserve a nonzero sequence root and its nullifier history; initialization is not a repair for missing snapshots or failed credits. After activation, verify nonzero state/funding roots, pause flags, verifier V2/enabled state and exact circuit/VK commitments. Separate legacy config `proofVerifierEnabled` fields are not the hidden-head verifier used by the current credit handler; inspect that handler before changing them.

### Separate epoch artifacts and verifier

The epoch circuit uses the same pinned tool installation but a separate five-input key. From the root in PowerShell:

```powershell
npm run gpru:epoch:circuit:compile
npm run gpru:epoch:prover:setup:dev
node scripts/tcap-epoch-setup.mjs status --rpc https://api.devnet.solana.com
node scripts/tcap-epoch-setup.mjs init --rpc https://api.devnet.solana.com --wallet C:/path/to/mother.json --args C:/path/to/tcap_epoch_v1/build/tcap_epoch_v1/dev/verifier-init-args.json
```

Replace paths with the retained matching set. Setup defaults to `circuits/tcap_epoch_v1/build/tcap_epoch_v1` and `dev/tcap_epoch_dev_only.zkey`. It verifies Ptau/zkey and exports six IC points; an existing prepared development Ptau may be selected with `GPRU_EPOCH_PTAU_FINAL_PATH`. The initializer is read-only unless `--send` is supplied, accepts matching disabled-upload resume, and requires explicit `rekey` for a mismatched existing key. The epoch verifier is a new 940-byte PDA at `[gpru:tcap-epoch-verifier:v1]`. The credit epoch is created by normal Mother-authorized credit. The existing global funding account uses the version-2 retained-root layout; an older version-1 account requires its separate governance-authorized in-place migration. There is no pool initialization or capture work. Credit epoch uses reserve accounting_epoch in the existing 201-byte layout.

### Existing reference Devnet activation: November 7 local preparation

The operator reported successful program deployments and the Windows native release build. Independent deployed-binary comparison remains unverified. Local preparation retained the previously validated matching credit and epoch sets in `protocol-test-runs/private-credit-20261107/credit` and `epoch`, verified all five source/runtime artifact hashes per set and the initializer-to-runtime VK encoding/commitments, and checked the Windows DLL against the Poseidon reference vector and arities 1–5. Node's `.env` now contains both six-field artifact sets and its native-library path; only those thirteen overrides were removed from `.env.local`. Unrelated configuration and the existing witness-directory setting were verified unchanged against private backups. This checkout-specific preparation is not a portable installation result.

Read-only Devnet checks at slots 519695668–519695833 found the existing enabled V2 credit verifier carrying a different key and no epoch verifier. The TCAP state root was active at sequence 5, with funding leaf count 1. The reviewed operations are six credit-rekey transactions and four epoch-initialization transactions, all within the standard 1232-byte packet limit. No activation transaction was signed or submitted by the assistant.

From the repository root in **Windows PowerShell**, the operator can execute these one-time operations with the retained matching artifacts and existing Mother keypair:

```powershell
node scripts/hidden-head-setup.mjs rekey-verifier --rpc https://api.devnet.solana.com --wallet tsn-protocol/services/tsn-node/keys/mother-node-keypair.json --args protocol-test-runs/private-credit-20261107/credit/dev/verifier-init-args.json --send
node scripts/tcap-epoch-setup.mjs init --rpc https://api.devnet.solana.com --wallet tsn-protocol/services/tsn-node/keys/mother-node-keypair.json --args protocol-test-runs/private-credit-20261107/epoch/dev/verifier-init-args.json --send
```

Require the first command's exact-key/fourteen-IC confirmation before proceeding to the second, then require its enabled/six-IC confirmation. Verify both exact key sets without sending:

```powershell
node scripts/hidden-head-setup.mjs init-verifier --rpc https://api.devnet.solana.com --args protocol-test-runs/private-credit-20261107/credit/dev/verifier-init-args.json
node scripts/tcap-epoch-setup.mjs init --rpc https://api.devnet.solana.com --args protocol-test-runs/private-credit-20261107/epoch/dev/verifier-init-args.json
```

Both checks should report an already-matching verifier with no transactions needed. An interrupted matching disabled upload can resume through these commands with the Mother wallet and `--send`; do not rerun `rekey-verifier` merely to resume. Preserve existing roots, nullifiers and witness state. Reload Node from a fresh PowerShell terminal only after both verifier checks succeed; inherited old artifact variables take precedence over `.env`. Live activation, multiwallet credit and complete epoch accounting remain unverified until the corresponding receipts and accounting are inspected.

## 8. Persist Node artifact settings and witness state

The credit prover for `hidden_head_v1` reads `GPRU_CIRCUIT_*` and the related `GPRU_` key and metadata settings. The separate `GPRU_EPOCH_` and `GPRU_TIN_DEBIT_` settings select the accounting and debit provers. Each circuit has its own proving key, verification key and metadata pin. Keep all six settings per circuit on a Node that generates proofs. Rechecking a serialized proof uses the configured verification key, metadata path and metadata pin, together with the circuit source and the enabled on-chain verifier. The adapter reads R1CS, witness WASM and the proving key only during generation. The [current circuit inventory](../tsn-protocol/programs/gpru/README.md#active-circuits) identifies their inputs and adapters.

Place the following in `tsn-protocol/services/tsn-node/.env`, using absolute paths for that machine. This example assumes the default artifact directory; a retained matching artifact set may use a different stable directory.

```dotenv
GPRU_CIRCUIT_BUILD_DIR=C:/your-checkout/tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1
GPRU_CIRCUIT_WASM_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1/main_js/main.wasm
GPRU_PROVING_KEY_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1/dev/hidden_head_dev_only.zkey
GPRU_VERIFICATION_KEY_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1/dev/verification_key.json
GPRU_PROVER_METADATA_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1/dev/dev-setup.json
GPRU_PROVER_METADATA_SHA256=<SHA256-of-your-exact-dev-setup.json>
GPRU_EPOCH_CIRCUIT_BUILD_DIR=C:/your-checkout/tsn-protocol/programs/gpru/circuits/tcap_epoch_v1/build/tcap_epoch_v1
GPRU_EPOCH_CIRCUIT_WASM_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/tcap_epoch_v1/build/tcap_epoch_v1/main_js/main.wasm
GPRU_EPOCH_PROVING_KEY_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/tcap_epoch_v1/build/tcap_epoch_v1/dev/tcap_epoch_dev_only.zkey
GPRU_EPOCH_VERIFICATION_KEY_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/tcap_epoch_v1/build/tcap_epoch_v1/dev/verification_key.json
GPRU_EPOCH_PROVER_METADATA_PATH=C:/your-checkout/tsn-protocol/programs/gpru/circuits/tcap_epoch_v1/build/tcap_epoch_v1/dev/dev-setup.json
GPRU_EPOCH_PROVER_METADATA_SHA256=<SHA256-of-your-exact-epoch-dev-setup.json>
GPRU_NATIVE_LIBRARY_PATH=C:/your-checkout/tsn-protocol/programs/gpru/target/node-native-funded-note/release/tsn_gpru_proof_contract.dll
GPRU_HIDDEN_HEAD_WITNESS_DIR=C:/your-checkout/private-state/hidden-head-witness
```

Calculate the metadata pin with `Get-FileHash -Algorithm SHA256 <metadata-path>` in PowerShell. Node loads inherited process variables first, then `.env.local`, then `.env`, without overriding existing values. Remove duplicate artifact overrides from `.env.local` and earlier terminal settings if `.env` is intended to be authoritative. Start a fresh terminal/process after changes; editing `.env` does not reload a running service.

The reference Windows checkout uses the retained matching credit set under `protocol-test-runs/private-credit-20261107/credit` and the equivalent epoch set beside it. The legacy generated builds were moved outside the active circuit tree to ignored `tsn-protocol/programs/gpru/research/local-builds/`. The default path above is for a fresh matching build. To check the retained credit set's enrollment on Devnet, run the read-only command below from the repository root. A matching enabled result lets Node use the retained set with the existing verifier.

```powershell
node --dns-result-order=ipv4first --no-network-family-autoselection scripts/hidden-head-setup.mjs init-verifier --rpc https://tsn-rpc-gateway.vercel.app --args protocol-test-runs/private-credit-20261107/credit/dev/verifier-init-args.json
```

Persist and protect the complete witness directory, including `credit-openings/<amountCommitment>.json`. The amount/blinding/token/nullifier journal is required for aggregate proving; public history cannot recover lost private openings. Keep it out of Git, logs and public/Cranker responses. TIP/funding snapshots can be reconstructed within 10,000-leaf/signature bounds. Established head/nullifier state needs its matching candidate snapshot; never substitute empty state. Back up restricted Receiver note envelopes and openings under the same access controls.

For a truly fresh activated TCAP root, create its empty snapshot only after verifying sequence zero and the canonical empty root. Run this PowerShell example from the Node service directory; it performs reads and creates one local file, with no signed transaction:

```powershell
@'
import asyncio, json, os
from pathlib import Path
import server
from hidden_head_witness import SparseTree
from gpru_crypto import poseidon_v1

async def initialize_empty_snapshot():
    _, root, sequence = await server._read_tcap_shared_replay_root()
    empty_tree = SparseTree(128, {}).root
    expected = poseidon_v1([empty_tree, empty_tree]).to_bytes(32, "big")
    if sequence != 0 or root != expected:
        raise RuntimeError("Existing TCAP state requires its matching snapshot; refusing empty bootstrap")
    directory = Path(os.environ["GPRU_HIDDEN_HEAD_WITNESS_DIR"])
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / ("tcap-" + root.hex() + ".json")
    with target.open("x", encoding="utf-8") as stream:
        json.dump({"version": 1, "heads": {}, "nullifiers": []}, stream)
    print("Created matching empty TCAP snapshot")

asyncio.run(initialize_empty_snapshot())
'@ | ..\..\..\.venv\Scripts\python.exe -
```

If the file already exists, inspect/validate it; do not overwrite it. Back up matching established snapshots, restricted Receiver storage and metadata under the deployment's access policy. Candidate snapshots alone do not advance on-chain state. Losing the private note envelope after a confirmed deposit can prevent settlement recovery even when public funding leaves remain available.

## 9. Configure services for one consistent deployment

Create each service's private environment from its `.env.example` without overwriting existing configuration. Configure explicit URLs for your deployment rather than relying on hosted TrustLink fallbacks. Example local addresses are gateway `http://127.0.0.1:8787`, Receiver `http://127.0.0.1:8010` and Node `http://127.0.0.1:8000`.

For the gateway, set `TSN_SOLANA_RPC_UPSTREAM_URLS` to reliable Devnet providers. The default adds public Devnet as a bounded fallback. Keep every provider on the same genesis hash; mainnet/localnet providers are not substitutes. `TSN_RPC_PROVIDER_TIMEOUT_MS` applies per provider. Provider health/ranking is learned on demand by default; a health response does not test every RPC method or establish blockhash visibility. Provider keys remain server-only.

For Receiver, configure `TSN_RPC_URL`, `TSN_PROGRAM_ID`, Node public verification pin, shared work credential, encrypted payload key and `TSN_RECEIVER_PUBLIC_URL`. Production storage uses Cloudflare D1 JSON records through the authenticated private record-store Worker; Firebase is retired. The guarded JSON adapter is for isolated local testing only: use `TSN_RECEIVER_STORE=file`, `TSN_ALLOW_LOCAL_JSON_STORE=true` and a protected `TSN_RECEIVER_LOCAL_FILE`. It is not a production fallback.

The local anchor is an ordered manifest with individual records in `<file>.d`. Work uses `epochs/<TCAP-accounting-address-label>--<digest16>/<kind>/<id-sha256>.json`; funding and TIN use `epochs/unassigned`, as does settlement before an authoritative verified accounting epoch exists. Metadata collections remain separate under `metadata/`. Runtime accepts only this canonical format. A missing anchor starts an empty new store, with files published by its first committed write; an old monolithic anchor fails with `TSN_RECEIVER_LOCAL_MANIFEST_INVALID` and is not converted or overwritten. Automatic legacy import and backup creation have been removed. Ordinary document reads load their indexed file, and queries read their collection; each validates the manifest and selected records without a cross-request cache. Initialization compaction and mutations retain full snapshots. A pending `<file>.d/transaction.json` represents an already committed multi-document write and must be recovered under the lock before records are exposed. Do not delete it or restore only the manifest. Protect and back up the anchor, entire companion directory and lock as one consistent unit with the Receiver quiescent; custom filenames need equivalent private-state exclusions. [Storage contracts](../tsn-protocol/services/tsn-receiver/lib/storage/local/README.md) and [verification](../tsn-protocol/services/tsn-receiver/docs/verification.md) record path validation, interrupted-write semantics and offline limits.

For Node, set `TSN_RECEIVER_URL` and any intended fallback to your Receiver, `TSN_RPC_URL` to the gateway, `TSN_PROGRAM_ID`, `TINS_PROGRAM_ID`, key material, loopback port, artifact settings and witness directory. The current archive repository `GITHUB_REPO` is fixed in Node's [core/configuration.py](../tsn-protocol/services/tsn-node/core/configuration.py); independent deployments must review/change that binding before enabling epoch archival. Receiver owns durable work storage; direct Node Firebase is removed and local JSON remains an isolated-test capability.

For Cranker, set `TSN_RPC_URL`, `TSN_RPC_FALLBACK_URL`, `PROGRAM_ID`, `TINS_PROGRAM_ID`, operator key paths and the Node public verification pin. Configure `TSN_LOCAL_RECEIVER_URL` for local operation. Startup pins a ready local Receiver; hosted selection requires explicit `TSN_ALLOW_HOSTED_RECEIVER_FALLBACK=true` and the intended `TSN_RECEIVER_URL`. An explicit `TSN_RPC_WS_URL` overrides the WebSocket URL derived from the HTTP RPC URL; replace any localhost value when using hosted RPC, and keep both endpoints on the same cluster. The reference hosted layout uses `TSN_RPC_URL=https://tsn-rpc-gateway.vercel.app` and `TSN_RPC_WS_URL=wss://api.devnet.solana.com`. Startup checks RPC version and Mother before leasing. Cranker admission uses the registered on-chain identity and signed challenge/session requests, not a shared Cranker API key.

Register each operator once after Mother exists, with the operator's own key selected:

```powershell
npm run tsn:cranker:register
```

Verify Mother/Cranker PDAs and operator public key. Setup writes private per-operator `operator-state.json`; it is not Node's state database. See [Cranker operator procedures](CRANKER-OPERATOR-GUIDE.md) and the [current daemon contract](../tsn-protocol/services/tsn-cranker-op-daemon/README.md).

### Hosted Receiver/RPC with a local Node

The [local relay checkpoint](references/LOCAL-NODE-RELAY-20261125.md) replaces Receiver-to-Node HTTP wake, application forwarding and Mother-signing callbacks with encrypted durable requests. Node opens outbound HTTPS connections, observes a payload-free revision cursor, claims requests and dispatches existing handlers in-process. Its diagnostic listener binds only to 127.0.0.1 and rejects remote peers; no public Node URL or tunnel is needed. Receiver remains the authoritative coordination service backed by D1. A hosted Receiver cannot write directly to workstation JSON without an agent or shared transport.

Keep `TSN_RECEIVER_URL=https://tsn-receiver-kappa.vercel.app` and `TSN_RPC_URL=https://tsn-rpc-gateway.vercel.app` in private Node configuration for this reference layout. These are source defaults; current deployments remain unverified. Preserve the existing service credential, Node verification seed/public pins and separate Mother key. Receiver no longer reads `TSN_NODE_URL`, `TSN_NODE_FALLBACK_URL` or `TSN_NODE_WAKE_TIMEOUT_MS`; private environment files were not edited. Production Receiver requires the D1 record-store configuration, while workstation JSON remains an isolated-test adapter.

`TSN_NODE_CACHE_DIR` defaults to the service-root `.node-cache` directory. It stores a bounded revision/work index without openings and AES-GCM-encrypted exact replies, using a separate HKDF domain from the existing Node verification seed bound to the primary Receiver URL. Preserve it across restarts, including uncertain execution reservations. Reconcile the original operation before replacing an uncertain request; deleting the cache can lose that evidence. The cache grants no authority and does not replace protected witness snapshots or amount-opening backups.

Credit, epoch and debit proving share one local lock. `TSN_PROVER_HEAP_MB` defaults to 2048 (512–4096 allowed); `TSN_PROVER_WASM_PAGES` defaults to 8192 (1024–32768 allowed). SnarkJS proving uses one thread and artifact hashes stream from disk. Heap and initial WASM values do not cap total process RSS; realistic proving performance and PC responsiveness remain unverified.

After reviewing/publishing Receiver source through the existing workflow, deploy it to the existing Vercel project with the new record-store settings and existing encryption/signing pins preserved. Verify that the host honors `maxDuration=180` for the relay routes, `/api/cranker/work` and `/api/cranker/settlement-signature`. The Cranker routes can spend up to 120 seconds awaiting a Node reply within the original lease. Rebuild SDK/browser code and reload local Node/Cranker under operator control. This transport change requires no program upgrade, account migration or key/artifact regeneration. Only Node, Cranker and the chosen application need workstation processes; hosted Receiver/RPC do not need local copies.

Before starting the reference layout, check that hosted Receiver `/api/health` reports `READY` and that the gateway answers `getGenesisHash` with `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`. Run each command in its own PowerShell terminal at the workspace root.

```powershell
npm run tsn:node:dev
npm run tsn:cranker:start
npm run protocol-tests:ui
```

Check the Node diagnostic route at `http://127.0.0.1:8000/network/recent-blockhash`, watch Cranker's Receiver selection and RPC readiness, and open XP at `http://127.0.0.1:4317`. The XP command rebuilds the SDK and its browser bundles and uses the local Node on Devnet. Cranker probes the local Receiver first, so an independently running READY Receiver on port 8010 can put it on a different queue from Node and XP. Use the same hosted Receiver across the three processes for this layout.

For a service smoke test, use a registered TIN and a Devnet wallet with the selected asset. Complete the payment message approval and stop at `FUNDING_READY` to keep the test message-only.

For the one-time permit upgrade, reconcile any older signed funding work first. From the repository root in WSL, run `npm run tcap:program:deploy:devnet` using the existing upgrade authority and configured Devnet RPC. Run `npm run sdk:build:all` from the repository root and load the matching Receiver build in your chosen deployment. Reload Node, Cranker and XP against that same Receiver with `npm run tsn:node:dev`, `npm run tsn:cranker:start` and `npm run protocol-tests:ui` in the existing PowerShell terminals. The receipt is created on the first successful redemption of each permit. [Activation and evidence](references/TSN-OPERATOR-GUIDE-20261105.md#tcap-one-time-deposit-permit-december-10-2026)

### Firebase-free storage with Cloudflare D1

Receiver now uses JSON records in Cloudflare D1 through the private [record-store Worker](../tsn-protocol/services/tsn-receiver/record-store-worker/README.md). The [Firebase-free checkpoint](references/FIREBASE-FREE-RECEIVER-20261125.md) records source and scoped checks. D1 Free currently allows 500 MB per database, 5 million row reads/day and 100,000 row writes/day; Workers Free quotas also apply. Requests stop when free quotas are exceeded. Vercel can remain the Receiver API host, and Node remains local.

For the [write-budget correction](references/D1-WRITE-BUDGET-20261125.md), deploy the updated record-store Worker first, then the updated Receiver, then reload the local Cranker. The existing schema, namespace and `DB` binding remain applicable. Idle Cranker loops read an opaque cursor from `GET /api/cranker/wake`; authenticated recovery checks run every ten seconds for signed funding and every sixty seconds for native work. Changed notifications and active queue draining trigger normal claims immediately. The record adapter suppresses identical writes, and the Worker reuses its guard row. Verify the dashboard's additional rows written over a fresh idle interval after all three updates are loaded; the daily total includes earlier usage.

Use a reviewed installed Wrangler CLI and a Cloudflare Workers Free account. These are operator-run provisioning commands from `tsn-protocol/services/tsn-receiver/record-store-worker`; none were executed in this task. Copy `wrangler.example.toml` to private `wrangler.toml`, then insert the actual database ID returned by creation:

```powershell
wrangler d1 create tsn-receiver
Copy-Item wrangler.example.toml wrangler.toml
wrangler d1 execute tsn-receiver --remote --file schema.sql
```

Initialize a genuinely fresh empty namespace only with `wrangler d1 execute tsn-receiver --remote --file initialize-empty.sql`. This plain INSERT refuses existing metadata. If existing work must be retained, export all Receiver collections first and use the private offline importer instead of empty initialization:

```powershell
node prepare-import.mjs --input C:/private/receiver-export.json --output C:/private/receiver.import.sql
wrangler d1 execute tsn-receiver --remote --file C:/private/receiver.import.sql
```

Replace paths locally. The importer accepts `TSN_RECEIVER_JSON_EXPORT` version 1 collections or the canonical Receiver manifest plus its companion directory. It preserves complete JSON rows and publishes namespace metadata last; a conflicting record cannot be overwritten, and an existing initialized namespace is refused. Partial imports remain unavailable to runtime until metadata exists. Retain the protected export and verify record counts, original signed attempts, leases, payload commitments and unresolved epochs before switching Receiver; live migration was not tested. Never delete the old Firebase data as a shortcut to a fresh queue.

Create a separate random service token locally, enter it through `wrangler secret put STORE_TOKEN`, then deploy the reviewed Worker using `wrangler deploy`. Set Receiver `TSN_RECEIVER_STORE=d1`, `TSN_RECORD_STORE_URL` to that actual Worker HTTPS URL, `TSN_RECORD_STORE_TOKEN` to the same token and `TSN_RECORD_STORE_NAMESPACE=tsn-receiver`. Keep the existing Node credential, public verification pin and payload-encryption key. The storage token belongs only to Receiver and the Worker; Node/browser/Cranker never receive it. Preserve the namespace prefix if customizing it; the prepared import/empty initializer must match.

Then deploy updated Receiver source through its existing user-controlled Vercel workflow and reload the existing local Node/Cranker processes. Firebase SDKs, direct Node Firebase adapters, Firebase-only wake-token route and rules/config are retired; Cranker uses existing authenticated polling. Old private `.env` values were untouched and do not configure the new store. No program deployment, account migration or proving-key regeneration is required. Keep Firebase infrastructure intact until the operator has verified the protected data transfer and live Receiver operation, then retire it through the provider console.

## 10. Start services and build the application

The operator starts each process in a separate terminal from the root. Start the gateway and Receiver first, then Node and Cranker, so dependencies are available:

```powershell
npm run rpc:gateway:dev
npm run tsn:receiver:dev
npm run tsn:node:dev
npm run tsn:cranker:start
```

Those four lines belong in four terminals. On Linux, start Node with the Linux virtual environment's Python from its service directory; the root `tsn:node:dev` alias contains a Windows interpreter path. Local Node/Cranker require persistent workers; Receiver can run in its configured Node.js API host, and gateway hosting must preserve its HTTP/WebSocket configuration.

The separate [TSN scripts package](../tsn-scripts/package.json) groups the existing service commands without adding a launcher or changing startup behavior. From the repository root, use `npm --prefix tsn-scripts run tsn:node:dev` and `npm --prefix tsn-scripts run tsn:cranker:start` in separate terminals for the hosted Receiver/RPC layout. Its Receiver, gateway and mempool UI scripts remain available for explicitly chosen local operation; no dependency installation is needed for this scripts-only package, and the existing service dependencies are still required.

Build and launch the reference XP with:

```powershell
npm run protocol-tests:ui
```

The scripts-only package exposes the same SDK/browser build and local XP launch as `tsn:xp`. From the repository root, run `npm --prefix tsn-scripts run tsn:xp`; from `tsn-scripts`, run `npm run tsn:xp`.

This builds the SDK/browser bundle and starts XP in local mode at port 4317. In hosted mode, XP targets the configured Receiver plus `/node` for Node APIs; Receiver `/intents` remains its authenticated Node ingress. Its environment can select `TSN_LOCAL_NODE_URL`, `TSN_LOCAL_RECEIVER_URL` and local gateway configuration. For your own app, install/build the workspace SDK through its `file:` dependency and use the existing [SDK setup](../tsn-protocol/tsn-docs/sdk/getting-started.mdx), [typed examples](../tsn-protocol/tsn-docs/sdk/examples/) and [payment guide](../tsn-protocol/tsn-docs/sdk/payment-guide.mdx). The SDK is currently a private workspace package; a public npm release is not established by its name.

For local XP with the workstation Node and hosted Receiver/RPC, set `TSN_LOCAL_NODE_URL=http://127.0.0.1:8000`, `TSN_LOCAL_RECEIVER_URL=https://tsn-receiver-kappa.vercel.app` and `TSN_RPC_URL=https://tsn-rpc-gateway.vercel.app` in private `protocol-tests/ui/.env.local`. The `--local` XP process loads that file, while hosted mode loads `.env`. Inherited process variables keep precedence. Match XP's Receiver with Node's and Cranker's so all three read the same work. A restart clears XP's in-memory wallet sessions, so preserve work IDs and reconcile pending deposits before starting another payment.

The full TrustLink Pay frontend/backend and mempool UI are optional application surfaces, separate from the minimum credit stack. Install their dependencies and database configuration before using `frontend:dev`, `backend:dev` or `tsn:mempool-ui:dev`. A TSN deployment does not automatically provision those applications' user records, notifications or external integrations.

## 11. Verify identity, funding, settlement and recovery separately

First check gateway RPC version/genesis, Receiver `/api/health`, Node `/network/recent-blockhash`, asset/reserve accounts and verifier status. Create or recover an owner-authorized private TIN through the current SDK/XP; verify its TIP record and finalized creation result. Direct and staged creation remain supported. Owner recovery authorization and Node resolution are different checks.

In XP, approve funding for one unexpired ready intent. When requested, approve the wallet's exact SPL token allowance, then sign the deposit permit message. Record the Cranker-paid deposit and confirm that the TCAP receipt matches the exact finalized transfer and funded leaf. Verify authenticated current or retained funded membership, the thirteen-input private-amount proof, lease-bound Mother authorization, confirmed credit, and owner commitment-opening/history recovery. Individual credit leaves reserve assets and liabilities unchanged. For epoch accounting, verify a complete 2–64-credit proof and a single pending-to-settled reclassification with preserved backing. A singleton epoch carries forward without delaying individual credit. Public singleton funding history can remain source-linkable.

Retain sanitized work IDs, version/lease metadata, transaction signatures, program/source/artifact hashes and resulting public state. `RECEIVED` settlement means coordination exists; it does not mean credit executed. Source compilation, program deployment, Node proof validation, chain confirmation and owner recovery must each have their own evidence.

Test altered amount/asset/note/opening, replayed nullifier, stale roots/lease, invalid proof and mismatched Memo at their enforcing boundary. Source removes signature-nullifier and unblinded amount-guessing formulas. Deposit amounts, epoch total, token, roots, points, ciphertext, accounts and timing can still permit inference; Node knows openings/routes and recipient/head correlation remains separate. A successful flow supplies no worldwide comparative privacy evidence.

The [November 5 public-only check](laboratory/experiments/EXP-20261103-funded-note-credit.md#public-only-deposit-to-credit-regression-2026-11-05) verifies the new nullifier differs from the former signature-derived formula but still links the reference pair through a funding tree containing only one deposit. A successful single-deposit credit tests execution, not an anonymity set. The read-only `scripts/check-funded-note-public-link.mjs` records public formula, receipt and singleton-root evidence; use a fresh output path when repeating the documented command. Larger-set privacy testing must account for public token/amount, selected-root membership and prior spend knowledge.

## 12. Diagnose failures without repeating uncertain payments

**XP reports `No RPC selected`.** A 200 from Node's `/settlement-networks` confirms the route endpoint responded. XP separately tries the local gateway and then the configured hosted gateway. Its status check gives each endpoint ten seconds to respond and requires `result: "ok"` from the gateway's JSON-RPC `getHealth`. Select **Network status → Sync now** in the open XP tab after restoring gateway access. [Gateway configuration](RPC-GATEWAY.md#local-development)

**Permit expiry and allowance.** Node verifies the exact owner signature and original funding preparation at attachment and before attesting Cranker execution. Use the existing intent and its same signed permit after a lost response. If the wallet has not approved the note-specific delegate, approve the exact SPL allowance before attachment. Once a funding note is redeemed, TCAP retains its marker permanently.

**Funding approval refused with a readable action.** `POST /network/funding/complete` now returns the owner status and a sentence that says what to do next, such as requesting a fresh readiness check or signing the permit again after the intent changed. The Receiver's cause is no longer collapsed into an opaque code. With `TSN_LOCAL_FLOW_LOGS` enabled, Node also logs one gated line containing the Receiver status and a fixed reason identifier, never prose, signed bytes or private values. A `STALE_STATE_VERSION` sentence means the intent advanced after readiness, so request a new readiness check rather than resending the old version. A readiness-expiry sentence means the permit deadline passed; the permit terms reuse that deadline and the chain rejects redemption at or after it. A transport failure returns a retry sentence and leaves the attachment outcome unknown, so read the original work before retrying. The owner signs once: the note-specific SPL delegate and the detached permit authorize the program to redeem later with a fresh Cranker blockhash and no owner signature.
**XP allowance validation.** `TIN_CREDIT_ALLOWANCE_TRANSACTION_INVALID` means XP rejected the signed approval before relaying it to RPC. XP checks the exact `ApproveChecked` instruction, the issued blockhash and the source wallet as sole signer and fee payer. Wallets can reorder legacy account keys and include valid, nonduplicate Compute Budget instructions. To load an updated validator, check the original work ID in Receiver before stopping XP, then run `npm run protocol-tests:ui` for local mode or `npm run protocol-tests:ui:live` for hosted mode and reload the page. Restarting XP clears its in-memory approvals. Confirm the original intent has no attached permit or deposit before authorizing a replacement.

**Funding RPC or submission failure.** Cranker fetches a fresh confirmed blockhash after leasing the permit, checks the twenty-block margin and checkpoints the signed attempt before broadcast. Gateway or Cranker fallback preserves that checkpoint's wire. A reported signature can represent a checkpoint without a broadcast. In the original XP session, **Check funding outcome** reads the same permit's redemption marker and Clock from one finalized bank. A matching redemption requires reconciliation with the existing work. XP clears a failed or unattached attempt only when the finalized permit deadline has passed, the marker is absent and the original Receiver state still matches. [Deposit ABI](laboratory/credit-abi.md#one-time-deposit-permit)

**Missing funding root.** `TCAP_FUNDING_ROOT_ACCOUNT_MISSING` blocks preparation. Inspect the canonical global root and initialize it using governance after deployment.

**Historical owner-signed deposits.** Preserve and reconcile earlier funding signatures and openings during an upgrade. The [November 18 staged-funding record](references/STAGED-FUNDING-20261118.md) and [funding isolation checkpoints](references/FUNDING-ISOLATION-20261125.md) document the former blockhash tuple and exact-wire recovery. The independent funding and native worker lanes continue to share the existing lease budget.

**Deployment RPC DNS failure before upload.** A failed preflight genesis or capacity read stops before upload, even when the SBF build succeeds. The wrapper retries temporary RPC failures, including Agave's `Error: error sending request for url`, and verifies any Devnet backup before a write. The workspace `Anchor.toml` cluster remains the default. `TRUSTLINK_DEPLOY_RPC_URL` overrides it for this invocation. Authentication, wrong-cluster and program/account errors stop the process. If both endpoints fail, [check WSL DNS](DEVNET-BUILD-DEPLOY.md#repair-wsl-dns-before-retrying) before rerunning the wrapper. [WSL verification record](references/TSN-OPERATOR-GUIDE-20261105.md#wsl-dns-deployment-preflight-2026-12-08)

**Post-deploy inspection failure.** The upload CLI returned success and verification remains incomplete. Inspect the deployed state and bytes before repeating the upgrade.

**TIP build cannot find `build-sbf`.** The `tip:build` task enters WSL before invoking the builder. Run `node scripts/solana-deploy-doctor.mjs --build-only` to check the installed v3 compiler toolchain.

**`Detected sbpf_version required by the executable which are not enabled`.** If the artifact is v3 and Agave prints this error locally before upload, run `npm run deploy:doctor` and check the upload CLI version. Agave 4.0 and newer recognize the active Devnet v3 feature address. If the on-chain loader rejects a previously uploaded buffer, compare the retained buffer with the intended ELF before retrying. [Devnet upload procedure](DEVNET-BUILD-DEPLOY.md#upgrade-from-the-v3-artifacts)

**`ELF error` with `invalid file header`.** Rebuild with the Agave 4 compiler and platform-tools v1.54 or newer. An older sBPF v3 ELF can have the correct version flags and still use a machine value and segment layout the current parser rejects. Anchor forwards the compiled ELF to Agave. [Build the v3 artifacts](DEVNET-BUILD-DEPLOY.md#build-the-v3-artifacts)

**Windows local Receiver lock access error.** The isolated JSON adapter now retries `EPERM`/`EACCES` only while opening its exclusive lock, with at most eight attempts and increasing delays totaling 1,120 ms. Access errors never trigger stale-lock deletion; existing contention handling stays separate. A transient denial can recover within that bounded window, while persistent access errors still fail and leave stored work unchanged. Load the corrected Receiver code in its existing service terminal before evaluating live recovery. A subsequent lease/confirmation must still be checked independently; an earlier `poll failed` line does not describe later work status. See [the current validation record](DOCUMENTATION_STATUS.md#tcap-credit-stack-correction-2026-11-15).

**TCAP funding-root rejection after confirmed funding.** The November 14 attempt failed TCAP's `InvalidFundingRoot` check (`6023`) despite selecting a recorded root. Its compiled account validator exceeded SBF's 4,096-byte stack frame; the corrected source heap-boxes decoded config/root/asset/reserve accounts and preserves the existing ABI and checks. Build the current TCAP source and verify the [offline compiled-program regression](references/TSN-OPERATOR-GUIDE-20261105.md#tcap-credit-account-decoding-correction-2026-11-15) before the operator deploys it. From the configured WSL repository prompt, `npm run tcap:program:build:devnet` builds and `npm run tcap:program:deploy:devnet` builds/deploys using the existing configured identity. This correction needs no account migration, root reset or proving-key change. Verify deployed-byte agreement separately; the reference upgrade at slot 522558160 was [independently matched](references/TSN-OPERATOR-GUIDE-20261105.md#corrected-tcap-deployment-verified-2026-11-15) to the tested artifact at finalized context slot 522559996. Preserve any signed failed attempt; after the corrected deployment is verified, use the existing failed-settlement resolver to inspect it before explicitly recording nonexecution. Releasing its lock can wake other eligible work; it does not requeue that failed attempt or repeat funding. A fresh proof, confirmed credit and owner recovery remain separate checks.

**Signed native submission rejected.** `phase=SEND` means broadcast did not return the expected signature; it does not establish whether chain execution occurred. Cranker now preserves numeric RPC/Solana codes, instruction index/custom program error from preflight, HTTP status or `TIMEOUT`, excluding provider messages, logs, URLs and signed bodies. Reload Cranker to use these diagnostics. An older `RPC_OR_TRANSPORT_ERROR` record cannot recover the discarded provider response. Reconcile its exact signature; an unsigned simulation with a fresh deadline tests program acceptance separately and cannot prove the original signed attempt succeeded or explain its rejection.

**Funding confirmed, settlement incomplete.** Preserve the deposit and original restricted note. Repair matching keys/snapshots or the specific rejected condition, then use the supported authenticated settlement retry/reconciliation for that work. Root-change retries reconstruct with the same note/nullifier. A saved submission signature requires chain reconciliation. Do not make a new deposit merely because settlement is `RECEIVED`, `REJECTED` or `FAILED`.

**TIP creation receipt rejection.** The old Node reason `TIP creation transaction version or signature is invalid` can occur while reconstructing the shared TIP route snapshot from a valid Solana transaction version 1. The corrected parser accepts legacy and numeric versions 0 and 1 and verifies their history signature, slot and instruction. Snapshot recovery also reconstructs earlier registry leaves committed before the scan key was added, under the exact selected root and count.

Deploy the updated hosted Receiver through the existing workflow and reload the local Node with `npm --prefix tsn-scripts run tsn:node:dev`. From the repository root, preview the existing settlement using `.\.venv\Scripts\python.exe -B scripts/retry-settlement-snapshot.py --work-id SETTLEMENT_ID`. Use the preview's settlement `stateVersion` with `--expected-version CURRENT_VERSION --execute` to requeue that work for fresh verification. Receiver requires the original confirmed deposit, matching settlement lineage and no execution state. Track the nested settlement status under the original funding work. [November 28 incident and verification](references/TSN-OPERATOR-GUIDE-20261105.md#tip-version-1-creation-receipt-recovery-november-28-2026)

An HTTP 409 from requeue is a Receiver decision before Node can start the next proving attempt. The utility displays allowlisted conflict codes. For the exact old TIP rejection, `SETTLEMENT_RETRY_REASON_NOT_ALLOWED` identifies a Receiver without the corresponding allowlist change. A stale-state or execution-state conflict calls for checking the current settlement, and a generic 409 leaves the cause unresolved.

**Debit stops during TIP snapshot reconstruction.** An off-curve coordinate pair in another committed TIP leaf can stop the earlier snapshot loader after `context_routes_ms` and before witness preparation. The corrected loader hashes the stored canonical field elements and checks the reconstructed root. Active debit routes still require valid curve points. After reloading Node, read the existing debit status. A `REJECTED` debit with `safeToReplace: true` can use a fresh debit approval. Preserve any debit with a saved signature or an unresolved outcome for its normal reconciliation.

**Settlement waiting behind an old signed failure.** Receiver holds the shared-root verification lock while a signed failed attempt is unresolved. Cranker cannot lease later settlement until Node can verify it. The guarded `POST /api/internal/node/work/resolve-failed` operation covers expired native credit whose exact authorized predecessor root and sequence remain unchanged in finalized TCAP state. It additionally requires absent transaction/history results, an invalid blockhash, a finalized height past its saved lifetime, exact stored authorization/checkpoint and confirmed funding lineage. Missing receipts alone cannot release the lock. A changed or advanced root, active authorization, RPC error or stale version leaves work unchanged.

From the repository root in Windows PowerShell, `.\.venv\Scripts\python.exe scripts/resolve-failed-settlement.py --receiver-url http://127.0.0.1:8010 --work-id FAILED_SETTLEMENT_ID --expected-version CURRENT_VERSION --signature SAVED_SIGNATURE` previews evidence after loading the corrected Receiver in its existing terminal. Replace the placeholders with the observed failed holder's ID, integer version and signature; pin the Receiver that owns those records. The utility loads Node `.env`, then `.env.local`, then process environment for its existing service credential. Add `--execute` to record nonexecution and wake dependent work. This keeps the old work `FAILED`, its signature/authorization/history and the original funding intact, and never requeues that failed attempt. Running Node/Cranker can then verify and submit other eligible work. Finalized successful receipts still use the separate receipt-reconciliation command; unsubmitted rejections use the existing retry command. See [the November 14 recovery evidence](DOCUMENTATION_STATUS.md#funding-confirmed-but-shared-root-verification-blocked-2026-11-14).

**Memo public-input count rejection.** `GPRU transaction record is missing its twelve public hidden-head inputs` came from an obsolete Node Memo-length guard rejecting the current thirteen-input proof. The corrected validator requires exactly thirteen; historical twelve-input receipt decoding remains separate. Reload Node and Receiver in their existing service terminals. For an unsubmitted REJECTED settlement with confirmed original funding, `.\.venv\Scripts\python.exe scripts/retry-settlement-snapshot.py --work-id SETTLEMENT_ID --expected-version CURRENT_VERSION` inspects the request; replace those placeholders with the observed ID/integer and add `--execute` only when requeuing. The authenticated Receiver endpoint admits this exact stored error, preserves funding/payload/rejection history and requires fresh Node verification. A different proof error or saved execution result is outside this recovery. See the [observed work and tests](references/TSN-OPERATOR-GUIDE-20261105.md#settlement-memo-validation-correction).

**Confirmed credit, `LEASE_INVALID` report.** Historically, Node authorization and co-signing could consume the Cranker’s 60-second lease before the final status report. Native hidden-head credit/epoch execution now has a bounded 180-second lease; a saved signed attempt still requires receipt reconciliation after expiry. A signed checkpoint is retained for reconciliation, and expiry must never authorize a replacement payment. The corrected authenticated CONFIRMED report validates the finalized receipt for that exact signed attempt, its reporting payer and expired lease generation, then changes only Receiver status. Cranker retries only temporary RPC/finality or report transport failures, using the identical report up to six times with a 25-second request deadline and five seconds between attempts. Remaining failure leaves the receipt pending; Cranker does not report a confirmed transaction as FAILED because its receipt write failed. Reload Receiver and Cranker to load this correction. For already FAILED records, `scripts/reconcile-settlement-receipt.py` previews the matching finalized receipt; `--execute` repairs status only. See the [dated receipt and command](references/TSN-OPERATOR-GUIDE-20261105.md#expired-cranker-confirmation-report).

**Native library or prover mismatch.** Confirm the host DLL/shared library, Poseidon arity four, metadata pin, thirteen-input VK, circuit source/WASM/R1CS/zkey hashes and on-chain fourteen-IC key. Reload the intended process from clean persistent configuration. Regenerating an unrelated key or resetting the state root is not a repair.

**Missing TCAP snapshot.** Use the sequence-zero bootstrap only for its verified empty root. Established head/nullifier state requires the exact matching snapshot/history. Keep prior snapshots and candidate files; neither TIP sync nor a fresh funding root reconstructs established TCAP state.

## Maintenance and remaining deployment gaps

This guide is the internal installation/operation entry for the experimental first release, v1. Agents must read [.agents/tsn-operator-guide-policy.md](../.agents/tsn-operator-guide-policy.md) when changing any installation, deployment, initialization, service/configuration, SDK integration or recovery method. Update the affected steps, source references and validation record in the same task.

A turnkey independent-network initializer, configurable program-ID coverage, production key ceremony, clean-machine replay, established-state disaster recovery and complete owner-workflow recovery remain unverified or incomplete. The November 5 finalized reference credit is bounded receipt evidence. The guide identifies the source obligations and available commands instead of representing those gaps as already delivered automation. Retained epoch/DNA payout/refund, debit/exit and cross-chain routes require their own initialization and verification; they are not stages of this native credit procedure.

## Shared funding roots and credit-epoch accounts

Current credit uses the canonical shared funding account, its authenticated current/recent roots and the private amount proof. Pool accounts, capture submissions, source-wallet admission counts, release calibration and the pool-recovery endpoint/CLI are retired. Receiver coordinates settlement and complete `TCAP_EPOCH_ACCOUNTING` work. Native settlement/epoch Cranker leases remain 180 seconds; the final blockhash, exact statement, current lease and durable signed checkpoint safeguards remain independent.

The first accepted credit opens a shared 136-byte account for that asset/accounting epoch; later credits reuse it. The current TSNP CPI charges its rent to Mother authority. Node queues a 2–63-credit batch after 120 slots from its first credit, or a full 64-credit batch immediately. A singleton stays open, and deposits without an accepted credit do not start this timer. Accounting marks the epoch accounted and advances its number; it does not close the account or reclaim rent. These are TCAP credit-accounting rules, separate from Node's seven-hour archive. The [ABI](laboratory/credit-abi.md#scheduling-recovery-and-activation) records the full lifecycle and the [November 16 checkpoint](laboratory/experiments/EXP-20261116-private-credit-epoch.md) verifies the reference two-credit batch. No new startup, recovery, deployment or migration command is introduced by this clarification.

The account layout is 6,209 bytes at the existing funding-root PDA, retaining the original current-root/count/frontier and adding 128 authenticated root/count records. Before operating the new runtime on an existing network, deploy matching TCAP, TSNP and GPRU program source, then perform the explicit governance-authorized funding-root migration. These are operator actions; no deployment or migration ran in this task. The credit circuit/public inputs do not change solely for pool removal, so do not regenerate or rekey matching artifacts merely for this account-authentication change.

From the repository root in Windows PowerShell, inspect the existing global account and the migration plan with the setup helper's explicit funding-root migration command. Reconcile all signed funding/settlement attempts against finalized chain history before migrating; the old pool-account runtime has no fallback after the program upgrade. Supplying the governance wallet and `--send` performs the one-time operation only after the operator has reviewed the plan. Preserve the current root/count/frontier, source IDs and witness state; do not substitute a new empty root. The [ABI](laboratory/credit-abi.md) gives exact offsets and [change record](laboratory/experiments/EXP-20261108-remove-funding-pools.md) records command validation.

Node reconstructs membership at the selected root/count and confirms it remains current or retained before publication/authorization. More than 128 newer deposited roots can retire an older proof context; unsigned work then requires fresh verification under the existing lease/version/no-checkpoint guards. The latest shared private head/nullifier state remains authoritative for replay. A signed attempt must be reconciled before replacement. Historical pool work is outside the supported dispatcher; preserve its stored signatures/history for separate inspection rather than replaying old capture recovery.

Receiver preserves domain 404 and bounded protocol rejections; signing endpoint/transport/HTTP 5xx availability failures can use the configured fallback and otherwise return a sanitized 503. Cranker maps only the exact signing-unavailable response to its current-lease unsigned retry reason. Node validates the exact unsigned native message and current lease before selecting the final confirmed blockhash; only the hash bytes may change before Mother and payer signing. Issuing context and lifetime remain checkpointed and used as minimum RPC context. No saved attempt or owner-signed deposit is refreshed by this path.

The [November 7 experiment](laboratory/experiments/EXP-20261107-private-credit-epoch.md) preserves the old pool timing, unavailable signing, store contention and expired-attempt investigations as historical evidence. Those pool commands are no longer operating procedures. Existing on-chain pool accounts remain inert historical records until separately authorized closure; removing their runtime does not reclaim rent or alter reserve custody.

## Private Channel checkpoint development

The experimental Private Channel route has TCAP custody and GPRU verification in source. XP's browser façade exports the channel SDK helpers. Its current payment handler takes the native credit route. Starting the reference services exercises native credit. A channel payment in XP still needs TIP channel-key enrollment and recovery, authorized funding-note issuance, and a service path that turns ordered Private Channels executions into a proven checkpoint. [Experiment and ABI](laboratory/experiments/EXP-20261209-private-channel-validity-batch.md)

For receipt preparation, the lab can read one block from a caller-pinned channel RPC and project exact successful packets in the operator's reported order. Supply the authorized wires and the expected preceding slot and blockhash. Treat the result as an operator report. The live adapter still needs to verify owner authorization and connect the ordered actions to the checkpoint witness and TCAP publication. [Read-only receipt projector](../scripts/private-channels-lab/channel-receipts.mjs)

Prepare a matching development proof and verifying key for the eleven-input `checkpoint.circom` relation with the [checkpoint fixture runner](../tsn-protocol/programs/gpru/research/private_channel_batch_v1/README.md#run-the-checkpoint-fixtures). Run `npm run gpru:program:build:devnet` and `npm run tcap:program:build:devnet` from the repository root for build-only verification. Inspect the compiler diagnostics and exact artifacts. The [Devnet deployment workflow](DEVNET-BUILD-DEPLOY.md#one-click-commands) uses the existing program identities. Upgrade GPRU first and then TCAP from WSL Bash, and check finalized byte parity with the new artifacts before activating the pilot. See the [dated Devnet comparison](references/TSN-OPERATOR-GUIDE-20261105.md#private-channel-sdk-and-devnet-readiness-december-9-2026).

The reference WSL installation uses Agave 4.2.2. With the authorized upgrade wallet configured, run from the workspace root in Ubuntu.

```bash
export TRUSTLINK_AGAVE_BIN="$HOME/.local/share/solana/install/releases/trustlink-cli-v4.2.2/solana-release/bin"
export TRUSTLINK_AGAVE_DEPLOY_BIN="$TRUSTLINK_AGAVE_BIN"
export TRUSTLINK_DEPLOY_RPC_URL=https://api.devnet.solana.com
node scripts/devnet-program-deploy.mjs deploy gpru &&
node scripts/devnet-program-deploy.mjs deploy tcap
```

After both upgrades, compare each finalized dump against the artifact that was uploaded.

```bash
channel_check_dir=$(mktemp -d)
check_program() {
  local program_id="$1" artifact="$2" dump="$channel_check_dir/$1.so"
  "$TRUSTLINK_AGAVE_DEPLOY_BIN/solana" program dump --commitment finalized --url "$TRUSTLINK_DEPLOY_RPC_URL" "$program_id" "$dump" || return
  python3 - "$artifact" "$dump" <<'PY'
from pathlib import Path
import sys

artifact, deployed = (Path(arg).read_bytes() for arg in sys.argv[1:])
if not deployed.startswith(artifact) or any(deployed[len(artifact):]):
    raise SystemExit(f"Finalized bytes differ from {sys.argv[1]}")
print(f"Finalized bytes match {sys.argv[1]}")
PY
}
check_program 6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR tsn-protocol/programs/gpru/target/deploy/tsn_gpru_proof_contract.so
check_program tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF tsn-protocol/programs/tcap/target/deploy/tcap.so
```

After verifying the deployed binaries, the Mother authority would initialize `GpruChannelVerifierV1`, upload all twelve IC points for the four-way circuit, and enable its exact circuit and key commitments. TCAP governance would then use that verifier to initialize a fresh channel ID for an active, approved classic SPL asset. TCAP derives the checkpoint from two empty 16-level Poseidon4 maps and initializes a separate 32-level binary funding tree. The new vault starts with zero recorded backing, and the checkpoint begins at sequence zero. The binary-tree evidence applies to its own circuit and key. Preserve any established route and its pinned verifier.

Use `readChannelContext` from `@trustlink/tsn-sdk/private-channel` with the activated route's mint, channel ID, circuit commitment and key commitment. It checks the finalized channel and its canonical vault, funding tree and enabled verifier. For a controlled pilot with the checkpoint witness and recovery data ready, use `prepareChannelDeposit` with the already authorized channel funding commitment and a decimal amount. Confirm the finalized `fund_private_channel_v1` transaction, exact vault and backing increase, and funding leaf, root and count. The SDK also builds the two-slot Memo publication and checkpoint instructions. A successful checkpoint advances two slots and closes the publication. A proven withdrawal also pays the bound token account and decreases backing when the asset permits withdrawals. Before funding, verify that the selected asset permits the pilot's intended recovery and payout. [SDK usage](../tsn-protocol/sdks/tsn-sdk/README.md#private-channel-pilot) · [Four-way checkpoint record](references/TSN-OPERATOR-GUIDE-20261105.md#tcap-four-way-private-checkpoint-december-9-2026)

Build the SDK before running the lab's wire and receipt checks. The lab uses the SDK's builders and converts SnarkJS artifacts locally. Exercise altered publication bytes, an unrecorded root/count pair, a mismatched payout account, and stale-head rejection when testing the activated route.

```powershell
npm run tsn:sdk:build
node --test scripts/private-channels-lab/channel-receipts.test.mjs scripts/private-channels-lab/transactions.test.mjs
```

## External-route runtime retirement, November 22, 2026

No cross-network settlement destination is enabled. Node discovery returns an empty route list and signed external intent verification rejects before destination RPC or debit authorization. The former intermediary hub, proof workers, destination payout adapter, registry configuration/deployment helpers and dedicated Cranker key-funding command are removed. Stale private configuration or old deployment records cannot restore the retired runtime; preserve those private files and previous chain state for reconciliation.

The root `test:real-integration` alias forwarded a nonexistent external-service test command and is removed without a replacement. The retained EVM package supports only `npm --prefix tsn-protocol/services/tsn-crosschain run build`, a non-emitting TypeScript check. Solidity research and local validators do not enable an adapter. Base, Arbitrum and Polygon remain planning targets; Ethereum L1 is outside the current integration scope.

After adopting this source update, operators review and rebuild the SDK and existing Cranker package before their own authorized reload. Native Solana IDs, account/instruction layouts, signing, funding, private credit, epoch accounting and recovery procedures retain their existing contracts. This task performs no service reload, deployment, signing or chain operation. The [November 22 maintenance record](references/TSN-POSITIONING-20261122.md) and [Node verification](../tsn-protocol/services/tsn-node/docs/verification.md#external-route-retirement-november-22-2026) record offline results and artifact limitations.

## TIN-to-public-wallet exit development

The [exit architecture record](laboratory/architecture-map.md#tin-to-public-wallet-exit-development) explains the experimental v1 circuit and the reserve and service changes required for activation. The [Node approval contract](../tsn-protocol/services/tsn-node/settlement/exit/README.md) verifies the exact wallet review message and destination against a synthetic SDK fixture.

With the existing pinned circuit tools, Python environment and Node native library installed, compile the exit circuit and check its synthetic witnesses from the workspace root in PowerShell:

```powershell
node tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/tools/compile.mjs
node tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/tools/test.mjs
```

The build writes R1CS, WASM and source hashes under `hidden_head_tin_exit_v1/build/native-tin-exit`. Reuse that build and the matching retained native calculator when their manifests pass. The test checks the 21-input statement and synthetic balance, destination and replay cases. [Exit verification record](references/TSN-OPERATOR-GUIDE-20261105.md#tin-exit-proof-and-approval-november-28-2026)

To create an exit-specific offline development key set from the retained circuit, run the following from the workspace root in Linux or WSL. Replace the two values with an existing prepared BN254 Powers of Tau file of power 18 or greater and its reviewed SHA-256. The helper verifies the transcript and generates a fresh exit-only artifact directory under `build/native-tin-exit/dev/` with pinned metadata. Treat these artifacts as offline development keys.

```bash
node tsn-protocol/programs/gpru/circuits/hidden_head_tin_exit_v1/tools/setup-dev.mjs \
  --ptau /absolute/path/to/prepared-development.ptau \
  --ptau-sha256 REVIEWED_SHA256
```

For a local Prover test, add `provingKey`, `verificationKey`, `metadata`, and `metadataSha256` to `workflows.exit.keys` in a test copy of the registry. Point at the exit-specific key files and keep the retained calculator manifest pin. Configure independent verification with `GPRU_TIN_EXIT_VERIFICATION_KEY_PATH`, `GPRU_TIN_EXIT_PROVER_METADATA_PATH`, and `GPRU_TIN_EXIT_PROVER_METADATA_SHA256`. The Node verifier uses these pins and the authenticated enrolled exit verifier account. The separate local proof test uses `GPRU_TEST_EXIT_METADATA_PATH` and `GPRU_TEST_EXIT_METADATA_SHA256` to opt into the development key set. Run `cargo test --locked proves_prepared_exit_with_matching_development_keys -- --ignored` from the Prover service directory in Linux or WSL. This test uses the retained Circom WASM calculator and native Rapidsnark with privately prepared synthetic inputs. [Prover contract](../tsn-protocol/services/tsn-gpru-prover/README.md)

The programs implement the native atomic payout under `tin_exit_v1`. For an established asset, governance and Mother must first reconcile the native backing and the outstanding retained withdrawal permits. `initialize_tin_exit_backing_v1` binds their approved totals to the exact reserve account hash, current shared root and sequence, funding root and leaf count, and accounting epoch. The program rejects a stale or insolvent snapshot. The governance policy must enable public exit on the asset, and the destination associated token account must exist when TCAP executes the payout. Live exit also requires a reviewed key ceremony and enrolled verifier, an authenticated executor, shared-root Receiver coordination, exact Mother and Cranker execution paths, and recovery from finalized owner history.

In XP, choose **TIN exit** after opening the connected owner's TIN, or **Wallet-to-wallet** with a connected wallet. Enter the recipient wallet, token mint, and amount, then select **Review payout** or **Review payment**. XP displays the exact base-unit amount and recipient's associated token account. Both paths are review-only. Restart XP using its existing command to load the matching review handler and browser bundle.

XP calls `reviewTinExitV1` through its browser SDK. The method verifies the returned amount and independently derives the destination using the reviewed mint and token program. The separate `sendTinExitV1` method needs an authenticated native executor and a local owner opening loader. It checks readiness and the prepared payout terms before requesting approval. Preserve the same work ID and private retry state if submission has an uncertain outcome. [TIN exit SDK reference](../tsn-protocol/tsn-docs/api-reference/sdk/modules/tin-exit.mdx)

## TIN-Debit implementation and local verification

**November 24 status:** the [canonical debit contract](../tsn-protocol/contracts/tin-debit-v1.json) and [Node component documentation](../tsn-protocol/services/tsn-node/settlement/debit/README.md) describe the integrated runtime. The domain/input-count mismatch is corrected to 26 public inputs. Node now has owner-authenticated preparation, signed-opening ingress, paired proving, attestation, lease authorization and exact Mother-message inspection. Receiver encrypts debit requests, serializes shared-root work and supports signed checkpoints, receipt reconciliation and expired unchanged-root nonexecution resolution. SDK/XP use the same private request for retries and expose the sender debit while later recipient recovery records a credit. Deployment and live payment remain unverified.

XP exposes **TIN debit** in its navigation and **Pay from TIN balance** on the connected-wallet overview. The debit panel has independent recipient, token, amount and status controls; resolve its recipient before approving a debit. Refresh the XP page to load these static HTML/JavaScript changes; the existing server reads those files for each request with `Cache-Control: no-store`. This UI correction needs no service restart, SDK rebuild, configuration change or program deployment. The debit deployment/verifier requirements below still apply to live execution.

If XP shows `Unknown encoding: base64url` during balance recovery, run `npm run tsn:sdk:browser:build` from the repository root and reload the open XP page. The rebuilt browser SDK reads the existing debit memos. After checking that the original debit finalized successfully, select **Open balance** or **Refresh balance** to recover its effect from history.

For slow debit verification, set `TSN_LOCAL_FLOW_LOGS=1` in the terminal when starting the updated Node. Match the Receiver work ID to the Node lease and transition logs, then compare `context_routes_ms`, `witness_ms`, `prover_lock_wait_ms`, `prover_child_ms` and `post_proof_ms`. The child duration includes proof generation, artifact validation and local proof verification. Receiver's public status supplies receipt and last-update timestamps. See the [November 26 verification record](references/TSN-OPERATOR-GUIDE-20261105.md#tin-debit-balance-recovery-and-node-timing-november-26-2026).

Run source checks from the root in PowerShell:

```powershell
npm run tsn:sdk:build
npm run tsn:sdk:browser:build
npm --prefix tsn-protocol/services/tsn-receiver run typecheck
node --test tsn-protocol/sdks/tsn-sdk/tests/tin-debit-client.test.mjs tsn-protocol/sdks/tsn-sdk/tests/gpru-tin-debit-record.test.mjs tsn-protocol/sdks/tsn-sdk/tests/gpru-chain-history.test.mjs tsn-protocol/sdks/tsn-sdk/tests/tin-owner-balance.test.mjs
npm run gpru:tin-debit:test
```

Run `node --import tsx --test tests/tin-debit-transition.test.ts` from the Cranker package. The canonical debit wire is 2,977 bytes with one 1,128-byte TSNP instruction and two 582-byte Memos. The Node suite uses `python -m testing.run_suite --native-library <absolute-compatible-native-library-path>` from its service directory; replace the placeholder with an existing library. The circuit README defines development setup/proof/recovery commands and pinned artifact requirements. Only matching current sources, R1CS, WASM and 26-input/27-IC keys may be enrolled. If debit setup fails after both development keys exist, preserve them and use its documented `--verify-existing` option to verify a newly recomputed disk-backed initial key against the retained initial key, then verify the existing contribution. Completed sets remain immutable; do not delete keys to force a fresh setup.

Debit proving requires separate `GPRU_TIN_DEBIT_CIRCUIT_BUILD_DIR`, `GPRU_TIN_DEBIT_CIRCUIT_WASM_PATH`, `GPRU_TIN_DEBIT_PROVING_KEY_PATH`, `GPRU_TIN_DEBIT_VERIFICATION_KEY_PATH`, `GPRU_TIN_DEBIT_PROVER_METADATA_PATH` and `GPRU_TIN_DEBIT_PROVER_METADATA_SHA256`. For this debit circuit, a process-only native compiler override uses `GPRU_TIN_DEBIT_CIRCOM_EXECUTABLE` plus `GPRU_TIN_DEBIT_CIRCOM_SHA256`; it requires version 2.1.9 and records executable provenance in the build manifest. Relative artifact paths follow the existing Node service working-directory convention. Existing credit/epoch artifacts remain separate. Receiver debit ingress requires the Node service credential; its Node projection releases the private request only through authenticated processing. Amount, TINs, opening and owner signatures must remain out of public execution, logs and command arguments.

The [November 25 preparation check](references/TIN-DEBIT-PREPARATION-20261125.md) found the dedicated verifier absent while the five other reference USDC context accounts had their expected owners. The checked GPRU, TCAP and TSNP deployed bytes match the retained debit builds. The private Node environments now reference the retained debit artifact set and its reviewed metadata hash. For a new deployment with a missing verifier, use the enrollment procedure below. The reference Devnet verifier was enabled at the November 26 read-only check. Preparation now signs canonical labeled TSN text and returns a clear HTTP 503 if the verifier is unavailable.

The [debit consent and lease correction](references/TIN-DEBIT-CONSENT-20261125.md) adds the resolved recipient name, name source and credential status to preparation, makes payment and opening consent wallet-readable, and includes debit in Receiver's current-lease Node authorization path. Deploy the updated Receiver through the existing hosted workflow. From the repository root, run `npm --prefix tsn-scripts run tsn:node:dev` and `npm --prefix tsn-scripts run tsn:xp` in separate terminals after stopping their prior instances. These off-chain changes use the existing verifier and program binaries. The sender sees three payment signatures, plus up to two cold-session recovery signatures.

GPRU uses the already locked bytemuck 1.25.1 as an explicit dependency for safe in-place verifier access. Its account remains 2,284 bytes with the same discriminator, field offsets and enabled byte; no migration follows from this loading fix. Inspect SBF diagnostics for stack-offset errors even when the compiler command exits zero.

For first-time debit activation, build and verify TSNP, TCAP and GPRU, deploy the reviewed matching binaries, enroll the separate Mother-governed debit verifier, configure the pinned proving artifacts and current shared-root snapshots, and load the updated services before a live debit. Preserve IDs, keys, credit verifier and existing state. An accepted Receiver work ID is pending coordination; verify its finalized receipt and both owners' independently recovered balances before calling the debit successful. Keep a failed signed attempt until receipt reconciliation or finalized expired unchanged-root evidence resolves it. A changed root with no proven outcome remains unresolved.

XP releases a request after matching CONFIRMED status or Receiver's `safeToReplace: true`. That flag requires exact work/payment identity and no retained lease. It covers initial rejection without an execution attempt, the specific pre-signing `TIN_DEBIT_AUTHORIZATION_LEASE_INVALID` failure with no attached authorization or execution history, and finalized, version/commitment-bound nonexecution resolution. Check the original work with `GET /api/work-status/<workId>` on the same Receiver before approving a new debit. Keep unresolved signed attempts for receipt reconciliation. An older attempt's status cannot clear a different pending debit.

At finalized Devnet slot 525816601 on November 24, 2026 at 15:14:29 Africa/Lagos, all three deployed executable payloads differed from the checked debit builds. The comparison validated the upgradeable-loader program/ProgramData tags, excluded the 45-byte ProgramData header and required any trailing payload padding to be zero. The checked binaries under `programs/gpru/circuits/hidden_head_tin_debit_v1/build/native-tin-debit/sbf/` have these SHA-256 values: GPRU `ce05a00d30008d9c3409b833888f143c52544573320e570c740711eb14e56994`, TCAP `2d79fad380ba2d7b75171f3fe5562c882119f6d2ad135ab205eb88b83993a60f`, and TSNP `a0cf32acda6c5ac77ab4bf05e9f2cab0ffa04c6ca0ae5974cbbff3bf474cd753`. GPRU capacity was 548,864 bytes for a 601,104-byte build; TCAP capacity was 1,636,352 for 1,661,488. Both require additional ProgramData capacity. TSNP's 1,574,144 bytes can hold its 1,088,312-byte build, but its deployed bytes still differ. These are time-sensitive observations; compare the exact intended artifacts again before and after an operator deployment.

All three observed program upgrade authorities were `78AacdSEWquuus5QyU654C7Gjb6gFb8okLNb8v1hn5MX`. Debit enrollment instead requires the Mother authority, observed as `FnTrWDNgsXedkoCxpgKvwmEF3By4G6wzu9oyoU1n9xUG` on Mother `ETNJWb2KDNdHSscVNbEiz1iWboddZdr8EPgmzw53hNkR`. The debit verifier `FTWa2Q7RdvdPguFPAA5VZHDp9UwUupkWfXpFYS41j9Hm` was absent. Do not substitute one authority for the other or change existing keys.

The exporter writes an unsigned initialize/seven-IC-write/enable plan, now consumed by the separate [debit enrollment helper](../scripts/tin-debit-setup.mjs). `gpru:verifier:init:devnet` selects the separate thirteen-input credit setup and must not be used for debit enrollment. The existing deployment helper supports `node scripts/devnet-program-deploy.mjs deploy gpru`, `deploy tcap` and `deploy tsn` from the repository root in PowerShell and bridges to WSL. Those commands rebuild the canonical `target/deploy` artifacts before upload, so the previously checked `sbf/` copies are not automatically the binaries they deploy. Review the canonical build bytes and resulting deployed bytes independently. No existing deployment helper or private environment file was changed for this handoff.

The new helper defaults to `status`, which performs account reads only. `init` also verifies the independently pinned metadata, source/R1CS/WASM/proving/verification-key hashes and existing real proof through the existing verifier adapter. It compares the entire nine-instruction plan with the current Mother authority and reconstructed instruction bytes/accounts. This reuses completed artifacts without downloading or regenerating the ceremony. Preview never reads a wallet, including when `--wallet` is supplied. These are operator-run commands from the repository root in PowerShell:

```powershell
node scripts/tin-debit-setup.mjs status
node scripts/tin-debit-setup.mjs init --metadata-sha256 6c877b506a167bac185cdce011501b23def6cf2a4dea5136e4ff0859dc607316
```

That metadata hash identifies the reviewed local development set, not a production ceremony. Optional `--build-dir` and `--plan` select another retained matching set; review its independent metadata pin rather than reusing this value. `GPRU_TIN_DEBIT_PROVER_METADATA_SHA256` supplies the pin when the flag is omitted. Explicit operator execution adds `--send --wallet <Mother-authority-keypair-path>` to the reviewed `init` command; replace the placeholder locally and never include key contents. The helper enforces Devnet genesis and current Mother authority, refuses conflicting account/key/IC bytes, skips matching chunks, re-reads after every confirmed transaction and enables only with all 27 matching points. An already matching enabled verifier is a no-op. Fourteen offline mocked checks and syntax passed; no live helper submission or wallet access was tested. Deployment parity is explicitly outside enrollment's checks and remains a separate prerequisite.

If enrollment prints `ws error: Unexpected server response: 403`, stop that invocation with Ctrl+C and inspect its reported signature and verifier state before retrying. The [November 25 enrollment recovery](references/TIN-DEBIT-PREPARATION-20261125.md#http-enrollment-confirmation-recovery) found the first initialization transaction finalized despite the old helper's expiry error. The corrected helper uses one signed HTTP broadcast and bounded HTTP status polling, with ten-second request timeouts and a two-minute confirmation budget. It prints the candidate signature before sending, pins the issued blockhash lifetime/context, and checks status again after a reported height expiry. Re-run the same pinned `init --rpc https://tsn-rpc-gateway.vercel.app --wallet <Mother-authority-keypair-path> --send` command to resume matching missing chunks. HTTP timeout or expiry remains an uncertain outcome requiring reconciliation; it does not establish that the transaction failed. Twenty-five offline enrollment/HTTP confirmation checks passed; live submission with the corrected transport remains operator-run.

These steps change the debit operating requirements only. No service, deployment, transaction signing or submission is performed here. The Node verification record and canonical records retain exact completed checks and pending artifact/chain validation. The older transfer tools below are historical offline evidence and must not be used to provision the debit runtime.

### Historical offline-recipient transfer, November 23, 2026

The [offline-recipient checkpoint](laboratory/experiments/EXP-20261123-offline-recipient-transfer.md) describes the separate twenty-input transfer circuit and in-memory witness builder. Only the sender supplies approval and an opening; the authenticated recipient point receives the matching homomorphic credit while the recipient is offline. Encrypted records support later owner recovery. The earlier [two-opening core](laboratory/experiments/EXP-20261123-private-transfer-core.md) and [participating-owner extension](laboratory/experiments/EXP-20261123-transfer-owner-recovery.md) are historical operational designs. Existing wallet deposit/credit code, account initialization, native credit and credit-epoch accounting procedures are unchanged; this transfer has no deployed instruction, service dispatch or XP flow.

From the root in Windows PowerShell, use the existing native GPRU library and pinned circuit tooling:

```powershell
npm run gpru:transfer:test
```

The command uses the workspace's `.venv/Scripts/python.exe` by default and checks the sender-only core/authorization contract and real R1CS witnesses. `GPRU_TRANSFER_PYTHON` can select another compatible interpreter, while `GPRU_NATIVE_LIBRARY_PATH` selects the host-native Poseidon library for this process. These are offline command settings rather than additions to Node's service `.env`. Compilation writes the corrected circuit's ignored `build/sender-only/`, preserving original two-opening `build/` evidence and all existing deposit-credit/epoch artifacts. Current commands have no old-artifact fallback.

An existing verified Powers of Tau file can supply the separate research circuit's development setup. Replace the example path with a retained file of sufficient capacity.

```powershell
node tsn-protocol/programs/gpru/research/hidden_head_transfer_v1/tools/setup-dev.mjs --ptau C:/path/to/prepared-development.ptau
npm run gpru:transfer:prove:dev
```

The direct setup command avoids the observed PowerShell npm-wrapper failure in which `-- --ptau` dropped the flag. It requires that retained file to exist, verifies it and the contributed transfer key, and refuses existing corrected key files. The second command generates and locally verifies a synthetic Groth16 statement and rejects changed public inputs. Corrected keys live under `hidden_head_transfer_v1/build/sender-only/dev`; the earlier two-opening `build/dev` files are preserved as historical evidence and cannot be used with the changed circuit despite its unchanged public-input count. Source/R1CS/WASM/key hashes must match. There is no verifier initializer, migration, deployment or service reload in these commands, and the existing thirteen-input deposit-credit verifier remains unchanged.

The archived owner round-trip script requires the matching November 23 SDK build with `dist/gpru/transfer-opening.js` and `dist/gpru/transfer-record.js`. The current SDK build omits those research modules. [Archived script](../tsn-protocol/programs/gpru/research/hidden_head_transfer_v1/tools/owner-roundtrip.mjs)

The round-trip tool also requires the matching transfer circuit/development-key artifacts and the same Python/native-library settings. It recovers the synthetic sender's credit history, signs sender approval/disclosure and prepares the paired witness and Memos using only the authenticated recipient point/public keys. Recipient private recovery inputs are withheld until after preparation and circuit/proof verification. The tool then recovers each encrypted successor independently, with a recipient wallet stub that rejects any attempted approval. It writes no owner seeds, openings or private witnesses to versioned files and performs no RPC, service or chain operation.

The research SDK used `withTinOwnerTransferOpeningV1` with sender leg `0` and `signTinTransferOpeningV1` for separate sender disclosure consent. The in-memory preparer required the independently validated sender registry/owner pin, authenticated routes/root lineage and selected TIP/TCAP snapshots. Node exposes no transfer-opening endpoint for the experiment. Sender and later owner recovery supported u128 accumulated balances while amounts remained u64. The research statement leaves recipient balances unopened. Its unaudited u128 lifetime bound depends on authenticated canonical lineage, nonresetting sequence and admitted-credit limits.

Later SDK successor recovery requires the exact independently verified twenty-input statement and an authenticated predecessor opening. The circuit binds full Memo hashes but does not prove encryption correctness, so recovery must also reconstruct the successor point. Live integration must preserve the offline-recipient contract; canonical-lineage enforcement, finalized transfer-history discovery, program/account enforcement, transport capacity, complete service/XP integration and production ceremony/audit remain separate engineering work.
