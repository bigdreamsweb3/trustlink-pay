import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { watchDeploymentUpload } from "./devnet-upload-progress.mjs";

export const devnetWslEnv = [
  "TRUSTLINK_AGAVE_BIN", "TRUSTLINK_AGAVE_DEPLOY_BIN",
  "ANCHOR_PROVIDER_URL", "ANCHOR_WALLET", "SOLANA_RPC_URL", "SOLANA_WALLET",
  "TRUSTLINK_DEPLOY_RPC_URL", "TRUSTLINK_DEPLOY_RPC_FALLBACK_URL", "TRUSTLINK_DEPLOY_RPC_READ_ATTEMPTS",
  "TRUSTLINK_DEPLOY_TRANSPORT", "TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS", "TRUSTLINK_DEPLOY_RECOVERY_ROUNDS",
  "TRUSTLINK_DEPLOY_BUFFER_SIGNER",
];

const executable = (name) => process.platform === "win32" ? `${name}.exe` : name;

function probe(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim();
}

function agaveBinCandidates(override) {
  if (override) return [override];
  const releases = join(homedir(), ".local", "share", "solana", "install", "releases");
  const installed = existsSync(releases) ? readdirSync(releases).sort().reverse() : [];
  return [
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
    ...installed.map((release) => join(releases, release, "solana-release", "bin")),
  ];
}

export function resolveDevnetToolchain() {
  const candidates = agaveBinCandidates(process.env.TRUSTLINK_AGAVE_BIN);
  for (const bin of new Set(candidates.map((candidate) => resolve(candidate)))) {
    const solana = join(bin, executable("solana"));
    const builder = join(bin, executable("cargo-build-sbf"));
    const keygen = join(bin, executable("solana-keygen"));
    if (![solana, builder, keygen].every(existsSync)) continue;
    try {
      const sbfVersion = probe(builder, ["--version"]);
      const platform = sbfVersion.match(/^platform-tools (v\S+)$/m)?.[1];
      const help = probe(builder, ["--help"]);
      const arch = help.indexOf("--arch ");
      const [, major, minor] = platform?.match(/^v(\d+)\.(\d+)(?:\.\d+)?$/) ?? [];
      const currentElfFormat = Number(major) > 1 || (Number(major) === 1 && Number(minor) >= 54);
      if (!currentElfFormat || arch === -1 || !/\bv3\b/.test(help.slice(arch, arch + 240))) continue;
      const solanaVersion = probe(solana, ["--version"]);
      if (Number(solanaVersion.match(/solana-cli (\d+)/)?.[1] ?? 0) < 4) continue;
      const rust = join(homedir(), ".cache", "solana", platform, "platform-tools", "rust");
      const rustBin = join(rust, "bin");
      if (!["rustc", "cargo"].every((name) => existsSync(join(rustBin, executable(name))))) continue;
      const rustlib = join(rust, "lib", "rustlib");
      const targetLib = join(rustlib, "sbpfv3-solana-solana", "lib");
      const buildStd = !existsSync(targetLib) || !readdirSync(targetLib).some((name) => /^libcore-.*\.rlib$/.test(name));
      if (buildStd && !existsSync(join(rustlib, "src", "rust", "library", "Cargo.lock"))) continue;
      return { bin, solana, keygen, builder, rustBin, platform, buildStd, solanaVersion, sbfVersion };
    } catch {
      // A broken or incompatible installation must not mask another installed release.
    }
  }
  throw new Error("Devnet needs an Agave 4 toolchain with cargo-build-sbf --arch v3 and cached platform-tools v1.54 or newer. Run the compatible cargo-build-sbf --install-only in WSL or set TRUSTLINK_AGAVE_BIN to its bin directory.");
}

export function resolveDevnetDeployCli() {
  const override = process.env.TRUSTLINK_AGAVE_DEPLOY_BIN;
  const candidates = agaveBinCandidates(override);
  if (!override && process.env.TRUSTLINK_AGAVE_BIN) candidates.unshift(process.env.TRUSTLINK_AGAVE_BIN);

  for (const bin of new Set(candidates.map((candidate) => resolve(candidate)))) {
    const solana = join(bin, executable("solana"));
    if (!existsSync(solana)) continue;
    try {
      const solanaVersion = probe(solana, ["--version"]);
      // Agave 3.1 checks the old sBPF v3 feature address, which is absent on Devnet.
      if (Number(solanaVersion.match(/^solana-cli (\d+)\./)?.[1] ?? 0) >= 4) {
        return { solana, solanaVersion };
      }
    } catch {
      // Continue looking if an installed CLI cannot run.
    }
  }
  throw new Error("Devnet uploads require Agave 4.0 or newer to verify the active sBPF v3 feature. Install a compatible CLI in WSL or set TRUSTLINK_AGAVE_DEPLOY_BIN to its bin directory.");
}

export function readDevnetSbfV3(artifact) {
  const bytes = readFileSync(artifact);
  if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1
      || bytes.readUInt16LE(18) !== 0xf7 || bytes.readUInt32LE(48) !== 3) {
    throw new Error(`Expected a current-format sBPF v3 ELF at ${artifact}. Rebuild with the Agave 4 toolchain before uploading.`);
  }
  return bytes;
}

export function buildDevnetSbfV3(tools, { workspace, manifest, artifact, keypair }) {
  mkdirSync(dirname(artifact), { recursive: true });
  const output = realpathSync(dirname(artifact));
  const stage = mkdtempSync(join(output, ".sbf-v3-"));
  try {
    const name = basename(artifact, ".so");
    if (keypair && existsSync(keypair)) symlinkSync(keypair, join(stage, `${name}-keypair.json`));
    const args = [
      "--manifest-path", manifest, "--arch", "v3", "--tools-version", tools.platform,
      "--no-rustup-override", "--skip-tools-install", "--sbf-out-dir", stage, "--", "--locked",
    ];
    const env = { ...process.env, PATH: [tools.rustBin, tools.bin, process.env.PATH].join(delimiter) };
    if (tools.buildStd) {
      args.push("-Zbuild-std=std,panic_abort");
      env.RUSTC_BOOTSTRAP = "1";
    }
    execFileSync(tools.builder, args, { cwd: workspace, env, stdio: "inherit" });
    const compiled = join(stage, basename(artifact));
    const bytes = readDevnetSbfV3(compiled);
    renameSync(compiled, join(output, basename(artifact)));
    return bytes;
  } finally {
    if (dirname(realpathSync(stage)) === output) rmSync(stage, { recursive: true, force: true });
  }
}

function redactDeploymentUrls(text) {
  return text.replace(/https?:\/\/[^\s"')]+/gi, (value) => {
    try {
      const url = new URL(value);
      return url.origin + (url.pathname === "/" ? "" : "/<redacted>") + (url.search ? "?<redacted>" : "");
    } catch {
      return "<redacted-url>";
    }
  });
}

function readDeployBufferAddress(solana, workspace, signer) {
  if (!signer) return undefined;
  try {
    const address = execFileSync(solana, ["address", "-k", signer], {
      cwd: workspace,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 4000,
    }).trim();
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? address : undefined;
  } catch {
    // Anchor still owns signer validation. This read only supplies the watcher with an address.
    return undefined;
  }
}

export function runAnchorDeploy({ solana, workspace, program, keypair, rpc, wallet, solanaArgs, env = {}, image, bufferSigner }) {
  const args = [
    "deploy", "--program-name", program, "--program-keypair", keypair,
    "--provider.cluster", rpc, "--provider.wallet", wallet, "--", ...solanaArgs,
    ...(bufferSigner ? ["--buffer", bufferSigner] : []),
  ];
  const bufferAddress = readDeployBufferAddress(solana, workspace, bufferSigner);
  const childEnv = { ...process.env, ...env };
  childEnv.PATH = [dirname(solana), childEnv.PATH].filter(Boolean).join(delimiter);
  console.log(`[devnet] $ anchor ${args.map(redactDeploymentUrls).join(" ")}`);

  return new Promise((resolveDeploy, rejectDeploy) => {
    const child = spawn("anchor", args, { cwd: workspace, env: childEnv, stdio: ["inherit", "pipe", "pipe"] });
    let stopProgress;
    child.once("spawn", () => {
      stopProgress = watchDeploymentUpload({ program, rpc, bufferAddress, image });
    });
    child.once("exit", () => stopProgress?.());
    let commandOutput = "";

    function forward(stream, destination) {
      let pending = "";
      function write(line) {
        const redacted = redactDeploymentUrls(line);
        commandOutput = (commandOutput + redacted).slice(-8192);
        destination.write(redacted);
      }
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        const lines = (pending + chunk).match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
        const last = lines.at(-1);
        pending = last && !/[\r\n]$/.test(last) ? lines.pop() : "";
        for (const line of lines) write(line);
      });
      stream.on("end", () => { if (pending) write(pending); });
    }

    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    child.once("error", (error) => {
      stopProgress?.();
      const failure = new Error(`Could not start anchor deploy for ${program}: ${redactDeploymentUrls(error.message)}`);
      rejectDeploy(failure);
    });
    child.once("close", (code) => {
      stopProgress?.();
      if (code === 0) resolveDeploy();
      else {
        const error = new Error(`Anchor deploy ${program} exited with status ${code ?? "unknown"}.`);
        error.commandOutput = commandOutput.trim();
        rejectDeploy(error);
      }
    });
  });
}

export function defaultDeployBuffer(program, bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return join(tmpdir(), `trustlink-${program}-${digest}-buffer-signer.json`);
}

export function ensureDeployBufferSigner({ solana, workspace, signer }) {
  if (existsSync(signer)) return false;
  const name = executable("solana-keygen");
  const uploaderKeygen = join(dirname(solana), name);
  const buildKeygen = process.env.TRUSTLINK_AGAVE_BIN && join(process.env.TRUSTLINK_AGAVE_BIN, name);
  const keygen = [uploaderKeygen, buildKeygen].find(candidate => candidate && existsSync(candidate)) ?? name;
  execFileSync(keygen, ["new", "--no-bip39-passphrase", "--silent", "-o", signer], { cwd: workspace, stdio: "ignore" });
  chmodSync(signer, 0o600);
  return true;
}
