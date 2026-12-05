# Chapter 5 · Building the first SBF artifact

**Status: EXPERIMENTAL.** This lab builds the Private Reserve Module (PRM) scaffold in Ubuntu on WSL. A successful run produces `target/deploy/prm.so` in the PRM workspace. Solana's runtime executes the compiled SBF instructions. The build uses the local source and toolchain along with dependencies Cargo can obtain from its cache or registry. [PRM Cargo manifest](../../tsn-protocol/programs/prm/Cargo.toml) · [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment)

## What happens during the build

`anchor --version` reports the CLI version in the current shell. `anchor build --no-idl` asks Anchor to build the SBF program and skip IDL generation for this pass. The Solana SBF build tool invokes `cargo metadata` to discover the workspace packages, dependencies and targets. Cargo may contact its registry during that step, before the compiler reaches `src/lib.rs`. The final `ls` runs only if both earlier commands succeed because `&&` joins the commands. [Cargo metadata](https://doc.rust-lang.org/cargo/commands/cargo-metadata.html) · [Anchor CLI reference](https://www.anchor-lang.com/docs/references/cli)

## Locate the failure before editing source

On December 5, 2026, the operator's command reported `anchor-cli 0.30.1`. Cargo then failed during metadata resolution while fetching `https://index.crates.io/config.json` with `Could not resolve host: index.crates.io`. This attempt stopped before compiling PRM. During follow-up checks, Ubuntu's ordinary lookup still timed out, Windows reached the registry endpoint with HTTP 200, and Ubuntu returned HTTP 200 when `curl --resolve` supplied an IPv4 address obtained from Windows DNS. That isolates the observed failure to Ubuntu's normal hostname resolution for the registry. The cause within the resolver setup remains unverified. [Cargo registry index](https://doc.rust-lang.org/cargo/reference/registry-index.html) · [WSL troubleshooting](https://learn.microsoft.com/en-us/windows/wsl/troubleshooting)

In Ubuntu, check the same hostname and HTTPS endpoint Cargo needs. `getent` tests the system lookup used by ordinary Linux applications. `curl` checks HTTPS without writing the response to a file.

```bash
getent ahostsv4 index.crates.io &&
curl -fsS --connect-timeout 5 --max-time 10 -o /dev/null -w 'HTTP %{http_code}\n' https://index.crates.io/config.json
```

If Ubuntu's lookup fails and Windows can resolve the same hostname, an operator can try restarting the affected WSL distribution with `wsl.exe --terminate Ubuntu` from Windows PowerShell after its active jobs have finished. Launch Ubuntu again and repeat the lookup. The termination stops every process in that distribution. A successful registry check verifies reachability for this request. Cargo still needs to resolve and download the full dependency set. [WSL basic commands](https://learn.microsoft.com/en-us/windows/wsl/basic-commands)

### Test a resolver for one build

The operator's retry on December 5 still timed out. Subsequent DNS queries from Ubuntu for both `index.crates.io` and `static.crates.io` timed out through the generated WSL nameserver. The DNS server on the active Windows Wi-Fi connection answered both queries. A temporary resolver using that server returned HTTP 200 for Cargo's registry configuration and the `anchor-lang` 0.30.1 crate download. The reason the generated WSL nameserver timed out remains unverified.

When the router answers DNS from Ubuntu, a private mount namespace can use it for the build. Write its verified address to a temporary `resolv.conf`, launch a shell with `unshare --user --map-root-user --mount`, and bind-mount the temporary file over `/etc/resolv.conf` inside that shell. Run the registry check and build inside the same shell. The root mapping grants mount privileges inside the namespace under the calling Linux user. The private mount disappears when the shell and its child processes exit. The DNS server address depends on the active network, so determine it for the current connection. [Linux mount namespaces](https://man7.org/linux/man-pages/man7/mount_namespaces.7.html) · [Linux unshare](https://man7.org/linux/man-pages/man1/unshare.1.html)

### Match the lockfile to the build toolchain

The retry returned `Registry HTTP 200` and then failed to parse PRM's version 4 `Cargo.lock`. The host shell reported Cargo 1.94.0. Solana 1.18.26 with platform-tools v1.41 uses Cargo 1.75.0, which expects the version 3 format here. `Cargo.toml` declares the direct dependency constraints. `Cargo.lock` records the exact dependency graph, including versions selected indirectly. The rejected lock also selected newer packages such as `blake3` 1.8.9 and `proc-macro-crate` 3.5.0, so format compatibility is only the first check. [Cargo lockfiles](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html) · [PRM Cargo manifest](../../tsn-protocol/programs/prm/Cargo.toml)

The operator used the existing TCAP version 3 lockfile as a starting point because TCAP and PRM share the exact `anchor-lang` and `solana-program` versions. After backing up PRM's generated lock and copying the TCAP lock into PRM, the operator ran `cargo +solana update --workspace` from the PRM root inside the DNS override. Cargo reconciled the lock with PRM's manifest and removed entries outside PRM's dependency graph, including `spl-transfer-hook-interface`. The copied lock remained at version 3, and the operator's output showed Cargo compiling dependencies. This verifies that Cargo passed the lockfile gate. Finishing the SBF build is a separate result. [TCAP lockfile](../../tsn-protocol/programs/tcap/Cargo.lock) · [Cargo update](https://doc.rust-lang.org/cargo/commands/cargo-update.html)

## Verify the first SBF artifact

After the registry check returns HTTP 200, run the build from the PRM workspace in Ubuntu.

```bash
cd /mnt/c/Users/codepara/Desktop/trust-link/tsn-protocol/programs/prm &&
anchor --version &&
anchor build --no-idl &&
ls -lh target/deploy/prm.so
```

Record the CLI version, the build result and the artifact listing. Use `readelf -h` to inspect the binary's ELF class, type and machine. Use `sha256sum` to identify the exact bytes for later comparison.

## Build evidence · December 5, 2026

**VERIFIED for the local SBF build.** With the version 3 lockfile and temporary DNS override, the operator's `anchor build --no-idl` compiled `prm` 0.1.0 and finished the optimized release build in 19m 38s. The artifact at `target/deploy/prm.so` was independently inspected at 185,560 bytes. Its ELF header reports `ELF64`, type `DYN` and machine `Linux BPF`. The recorded SHA-256 identifies this build's bytes.

```text
a3d6d6240241219deffdf2b3a2da78c643d71935843f4505301dabb555adf22d
```

The build checkpoint covers compilation and artifact inspection. IDL generation, validator deployment and execution of `ping` are separate checks. The next lab can inspect the generated IDL before sending a transaction on a local validator. [PRM entrypoint](../../tsn-protocol/programs/prm/src/lib.rs)

[Previous · From a Rust function to a Solana instruction](04-from-rust-function-to-solana-instruction.md) · [Book contents](README.md)
