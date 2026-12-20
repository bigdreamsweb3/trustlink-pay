# Devnet build and deploy

TrustLink program builds and deployments are Devnet-only. There is no localnet
workflow for these programs.

## Current Devnet upgrades

Devnet enables sBPF v3 and disables new deployments and upgrades of v0–v2.
The loader rejected a fully uploaded TSNP v0 binary on December 8, 2026 with
`Detected sbpf_version required by the executable which are not enabled`.
The deployment tasks now build and check an sBPF v3 ELF before uploading.
[Validation record](references/TSN-OPERATOR-GUIDE-20261105.md#devnet-sbpf-v3-upgrade-recovery-2026-12-08)

### Build the v3 artifacts

The Windows npm tasks forward to Ubuntu before building TIP, TSNP, TCAP or
GPRU. The reference setup uses Agave 4.2.2, `cargo-build-sbf` 4.1.0 and
platform-tools v1.54. Set `TRUSTLINK_AGAVE_BIN` to the matching Agave `bin`
directory to select it explicitly. On a fresh WSL installation, run that
directory's `cargo-build-sbf --install-only --tools-version v1.54` to cache
the compiler. The artifact check requires the current `EM_BPF` machine value
and sBPF v3 flags. If the target library is absent, Cargo
builds it from the bundled Rust sources and may fetch their pinned dependencies.
Each build uses its existing lockfile and publishes the `.so` in its own
`target/deploy` directory. Anchor IDL generation is a separate step.
[Build and verifier results](references/TSN-OPERATOR-GUIDE-20261105.md#current-format-sbpf-v3-artifacts-and-anchor-upload-2026-12-08)

### Upgrade from the v3 artifacts

The npm wrappers upload through `anchor deploy` in the program's workspace.
Anchor 0.30.1 hands the prepared artifact to `solana program deploy` from its
process `PATH`. The wrappers place the selected Agave 4 CLI first on that
`PATH` and pass the verified Devnet RPC, wallet and exact program keypair.
`TRUSTLINK_AGAVE_DEPLOY_BIN` selects that CLI explicitly. `npm run deploy:doctor`
prints the build and upload tools. The uploader enforces feature verification
and normal transaction preflight.

Use the [npm commands below](#one-click-commands) with the configured Devnet RPC
and authorized upgrade wallet. The wrapper builds the artifact before sending
transactions. For TSNP, TCAP and GPRU, the default buffer signer includes the
program name and artifact hash. Keep a signer if its upload needs to resume.
A retained buffer for an older binary remains available for reconciliation.

During each upload attempt, the wrapper starts a confirmed `getAccountInfo`
read for the staging buffer as soon as Anchor starts, then samples about every
15 seconds. The same terminal shows the count and percentage of matching
nonzero ELF bytes. `Buffer matches the ELF. Awaiting upgrade result` confirms
an exact artifact match with any extra buffer capacity zero-filled. Anchor
reports the upgrade result separately.

`upload buffer absent` means the confirmed RPC read found no buffer account.
`upload progress unavailable` reports a failed buffer read or validation. The
samples are informational. Anchor's result and the existing retry rules
determine how the attempt ends.

After an upgrade, dump the program at finalized commitment and compare the local
artifact with the corresponding prefix of the deployed bytes. Any remaining
ProgramData capacity should contain zero padding. Reconcile an uncertain CLI
result before retrying.

## TIP-only retry and visible upload progress

`npm run programs:devnet:deploy:all` runs TIP first, then the TSNP/TCAP/GPRU wrapper. An interrupted TIP stage prevents the other builds. To retry TIP alone, run the following in WSL Bash.

```bash
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
TRUSTLINK_DEPLOY_TRANSPORT=quic \
TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS=5 \
npm run tip:deploy
```

The TIP script accepts explicit RPC, transport and signing-round overrides while preserving the configured wallet and program identity. Its default is RPC transport with twenty signing rounds. Agave 4 uses `--use-rpc` for sends through the RPC provider and its default QUIC transport for validator TPU connections. Each signing round is roughly one blockhash lifetime, about a minute. Five rounds give a shorter retry budget than twenty. Actual completion depends on network and provider conditions.

TIP creates or reuses a buffer signer in the WSL temporary directory. Its filename includes the artifact's SHA-256. If Anchor fails, the wrapper keeps the signer for a retry with the same artifact. The wrapper removes the signer file after Anchor exits successfully. Reconcile RPC or QUIC failures with deployed program state before retrying. Verifier initialization, TCAP root activation, Node configuration and TIN migrations follow their own procedures. [Deployment and first-credit evidence](DOCUMENTATION_STATUS.md)

## One-click commands

From the repository root, run `npm run deploy:doctor` to check toolchain selection before upgrading. The Windows npm tasks forward the command and configured deployment overrides to Ubuntu.

From the repository root in Ubuntu/WSL, configure the existing Devnet RPC and
authorized upgrade wallet:

```bash
export ANCHOR_PROVIDER_URL="https://api.devnet.solana.com"
export TRUSTLINK_DEPLOY_RPC_URL="$ANCHOR_PROVIDER_URL"
export ANCHOR_WALLET="$HOME/.config/solana/id.json"
export SOLANA_WALLET="$ANCHOR_WALLET"
```

You may explicitly enter Ubuntu first if needed:

```powershell
wsl.exe -d Ubuntu
```

The reference checkout is `/mnt/c/Users/codepara/Desktop/trust-link` in WSL.
Run `npm run programs:devnet:deploy:all` to build and deploy all four programs.
Run `npm run programs:devnet:deploy` for TSNP, TCAP and GPRU.

Deploy one program from the WSL prompt.

```bash
npm run tip:deploy
npm run tsn:program:deploy:devnet
npm run tcap:program:deploy:devnet
npm run gpru:program:deploy:devnet
```

Build only.

```bash
npm run tip:build
node scripts/devnet-program-deploy.mjs build all
```

### Run Anchor directly in WSL

After a successful build, use the matching Agave 4 `bin` directory on `PATH`
before calling Anchor. This example upgrades TIP on public Devnet from the
repository root using the existing reference wallet.

```bash
export PATH="$HOME/.local/share/solana/install/releases/trustlink-cli-v4.2.2/solana-release/bin:$PATH"
cd tsn-protocol/programs/tip
anchor deploy --program-name tins_program \
  --program-keypair target/deploy/tins_program-keypair.json \
  --provider.cluster devnet --provider.wallet "$HOME/.config/solana/id.json" \
  -- --use-rpc --commitment confirmed --max-sign-attempts 5
```

GPRU requires `--program-name tsn_gpru_proof_contract` and
`--program-keypair gpru-program-keys/gpru-program-keypair.json` in its
workspace. The npm commands provide preflight keypair and capacity checks,
provider fallback and buffer recovery.

The TSNP/TCAP/GPRU wrapper runs `deploy:lockfiles:stabilize` and `deploy:doctor`.
Its deploy mode verifies Devnet before upload and checks ProgramData afterward.
TIP also verifies Devnet genesis before uploading.

The TSNP/TCAP/GPRU wrapper keeps each workspace's `Anchor.toml` cluster first by
default, then uses `ANCHOR_PROVIDER_URL` or `SOLANA_RPC_URL` if that cluster is
absent. `TRUSTLINK_DEPLOY_RPC_URL` deliberately overrides that selection for
this wrapper without editing saved configuration; the example above selects
public Devnet explicitly. TIP and initialization helpers retain their own RPC
selection rules.

Before creating a buffer or submitting a transaction, the wrapper verifies
Devnet's genesis hash and inspects ProgramData capacity. Each read retries
temporary DNS, connection, timeout, HTTP 429 and server failures three times,
with two- and four-second waits and a thirty-second limit per command.
The bare Agave message `Error: error sending request for url` also triggers
these read retries.
`TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS` accepts 1–5 attempts. After repeated
availability failure, it checks `TRUSTLINK_DEPLOY_RPC_FALLBACK_URL`, defaulting
to public Devnet; set that variable to `none` to disable backup selection.
Authentication failures, a different genesis hash and account/program errors
stop the operation. A genuinely missing program permits initial deployment
only after Devnet verification. The selected endpoint supplies the complete
capacity inspection, any extension, upload and post-deploy inspection; upload
errors do not switch providers. Public Devnet can also rate-limit requests, so
exhausted backup reads still stop before upload.

The expected Devnet program IDs are:

```text
TSN  TSN31jddtsmUg4D5aEdhY31nwB1e53VJJg9X8NoRP8V
TCAP tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF
```

### Repair WSL DNS before retrying

If the configured RPC and public Devnet both fail during the genesis check,
compare Windows and Ubuntu DNS from PowerShell. Replace the Helius hostname
with your configured provider's hostname if it differs.

```powershell
Resolve-DnsName devnet.helius-rpc.com
Resolve-DnsName api.devnet.solana.com
wsl.exe -d Ubuntu -- getent ahostsv4 devnet.helius-rpc.com api.devnet.solana.com
```

If Windows resolves both hostnames and Ubuntu times out, inspect
`/etc/resolv.conf` in Ubuntu. With `generateResolvConf = false` in
`/etc/wsl.conf`, a static nameserver can become unreachable after a network
change. Back up the resolver file and configure a primary and secondary
nameserver that answer from Ubuntu. Recheck both hostnames in Ubuntu after a
short delay before retrying the deployment command.

### Required upgrade gate before credit bootstrap

Run the TCAP deploy command after any change to the on-chain account layout or
instruction ABI. In particular, `migrate_tcap_config_layout_v1` is required to
convert the older Devnet config account. Running the bootstrap before this
upgrade produces `InstructionFallbackNotFound`; that means the old bytecode is
still deployed and no migration occurred.

Verify the deployed program after the upgrade and record `Last Deployed
In Slot`, program authority and matching binary evidence before continuing:

```bash
solana program show tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF \
  --url "$ANCHOR_PROVIDER_URL"
```

Only after verifying the intended binary and actual old account layout should you perform a required config migration. The historical bootstrap below is separate from current native funded-note setup.

## Current credit source and hidden-head status

The TSN CPI wrapper and TCAP shared-root Memo-credit instruction are present in
source. Verify the affected program builds and the matching binaries are
deployed before treating this as a live transfer path. The retained legacy V1 receipt smoke helpers require
`TCAP_ALLOW_LEGACY_V1=1` and are not current root-package credit aliases.
Do not enable them for a new funded-note transfer.

The current funded-note path verifies the unchanged sender deposit, confirms
funding, then uses Node's root-selected witness/prover and Mother-authorized
TSNP -> TCAP -> GPRU validation. TCAP changes shared state and liability
classification only after proof verification. The funding root, thirteen-input
V2 verifier/key and persistent Node artifacts require separate initialization.
Use [Build and operate your own TSN](RUN-YOUR-OWN-TSN.md) for the complete
sequence and [the credit ABI](laboratory/credit-abi.md) for account constraints.
Compilation and deployment remain separate from a live credit.

The deploy helper uses `confirmed` commitment and 20 signing attempts by
default because large SBF upgrades can exceed a single blockhash window. It
only pre-extends an existing ProgramData account when the artifact does not
fit. The individual TSNP and TCAP aliases select QUIC first, and the individual
GPRU alias selects RPC first. Each uses one recovery round with the same buffer.
`TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS` overrides the per-upload signing budget.
To override transport or recovery rounds, invoke the wrapper directly because
the individual aliases set those two variables themselves.

```bash
TRUSTLINK_DEPLOY_TRANSPORT=quic TRUSTLINK_DEPLOY_RECOVERY_ROUNDS=2 \
node scripts/devnet-program-deploy.mjs deploy tcap
```

The direct wrapper defaults to RPC first and three recovery rounds;
`TRUSTLINK_DEPLOY_RECOVERY_ROUNDS` accepts 1–5.

Before uploading TSNP, TCAP or GPRU, the helper creates or reuses a protected
buffer signer in the WSL temporary directory. Its default name includes the
artifact's SHA-256, so retries of the same binary can reuse its buffer. A
successful upload and post-deploy inspection remove an automatically created
signer. Exhausted uploads or a
failed post-deploy inspection retain it and report the incomplete outcome.
Inspect chain state and deployed bytes before resuming an uncertain upload.
Set `TRUSTLINK_DEPLOY_BUFFER_SIGNER` to take ownership of a specific signer
path. Never publish the signer file or its seed phrase.

Do not run these commands against localnet. After deployment, run only Devnet
preflight, simulation and explicitly approved Devnet transactions.

## Historical TCAP credit bootstrap defaults

The following retained epoch/AcceptedIntent fixture describes a separate historical smoke-test family. Its commands are not the current funded-note installation procedure and are not present as root-package credit aliases. Use [the current operator guide](RUN-YOUR-OWN-TSN.md) for new native credits.

`npm run tcap:credit:bootstrap:devnet` is retained only as a legacy migration
diagnostic and is fail-closed by default. It automatically loads the checked-in
non-secret record directory at
`protocol-tests/tcap-credit-devnet.defaults.env`. It contains the current
Devnet program IDs, governed Stable-TCAP mint and stable PDA addresses so the
bootstrap can be run as one command. Shell environment values still override
the defaults for an intentional record update.

The bootstrap derives every canonical PDA and verifies that the corresponding
Devnet account exists and is owned by the expected program. Defaults do not
provide private keys, authorization commitments, roots, nullifiers or intent
data; those remain explicit owner/TSN inputs and the bootstrap refuses to
fabricate them. When governed Devnet records or program deployments change,
update the defaults file and re-run the bootstrap verification before using
the generated `protocol-tests/tcap-credit-devnet.env`.

When `TCAP_INTENT_COMMITMENT` is not supplied, bootstrap derives the controlled
Devnet payment commitment as SHA-256 over the domain
`TSN_PAYMENT_INTENT_COMMITMENT_V1`, followed by the ordered fields
`epoch_id`, `amount`, `token_id`, token mint, tip-root commitment, policy
commitment, replay nonce, validity window, TSN settlement commitment, asset
commitment and GPRU-scope commitment. These fields must still be supplied by
the authorized Devnet payment setup. The resulting intent is funded and
accepted in one transaction containing `tsn_fund_epoch_treasury` followed by
`tsn_accept_intent`; if the wallet token account or balance is absent, the
bootstrap fails instead of fabricating a payment.

The checked-in Devnet defaults use `TCAP_AMOUNT=1`, one base unit. The governed
Stable-TCAP fixture uses two decimals, so this represents `0.01 TCAP`;
bootstrap verifies the mint account's live decimals before it
can submit funding. Change the amount or `TCAP_MINT_DECIMALS` only when the
governed Devnet mint record changes, and do not add authorization secrets to
the defaults file.
