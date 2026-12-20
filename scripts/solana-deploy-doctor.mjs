import { devnetWslEnv, resolveDevnetDeployCli, resolveDevnetToolchain } from "./lib/devnet-sbf.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { runInWsl } from "./run-in-wsl.mjs";

if (process.env.TSN_NATIVE_SOLANA_TOOLS !== "1") runInWsl({ forwardEnv: devnetWslEnv });

const root = process.cwd();
const pinnedProgramCrate = "1.18.26";
const requiredAnchor = "0.30.1";


function compareVersions(left, right) {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}


function getCargoLockVersion(body) {
  const match = body.match(/^version = (\d+)$/m);
  return match?.[1] ?? null;
}

function parseCargoLockPackages(body) {
  const packages = new Map();
  const blocks = body.split(/\r?\n\[\[package\]\]\r?\n/).slice(1);

  for (const block of blocks) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    if (name && version) {
      if (!packages.has(name)) packages.set(name, []);
      packages.get(name).push(version);
    }
  }

  return packages;
}

function packageVersions(packages, name) {
  return packages.get(name) ?? [];
}

function hasPackageVersion(packages, name, predicate) {
  return packageVersions(packages, name).some(predicate);
}

function read(path) {
  return readFileSync(join(root, path), "utf8");
}

const tools = resolveDevnetToolchain();

const tsnAnchorPath = "tsn-protocol/programs/tsn/protocol/Anchor.toml";
const tinsAnchorPath = "tsn-protocol/programs/tip/Anchor.toml";
const tinsCargoPath = "tsn-protocol/programs/tip/Cargo.toml";
const tsnLockPath = "tsn-protocol/programs/tsn/protocol/Cargo.lock";
const tinsLockPath = "tsn-protocol/programs/tip/Cargo.lock";
const tcapAnchorPath = "tsn-protocol/programs/tcap/Anchor.toml";
const tcapCargoPath = "tsn-protocol/programs/tcap/programs/tcap/Cargo.toml";
const tcapLockPath = "tsn-protocol/programs/tcap/Cargo.lock";

const tsnAnchor = read(tsnAnchorPath);
const tinsAnchor = read(tinsAnchorPath);
const tinsCargo = read(tinsCargoPath);
const tsnLock = read(tsnLockPath);
const tinsLock = read(tinsLockPath);
const tcapAnchor = existsSync(join(root, tcapAnchorPath)) ? read(tcapAnchorPath) : null;
const tcapCargo = existsSync(join(root, tcapCargoPath)) ? read(tcapCargoPath) : null;
const tcapLock = existsSync(join(root, tcapLockPath)) ? read(tcapLockPath) : null;

const requiredSnippets = [
  [tsnAnchorPath, tsnAnchor, `anchor_version = "${requiredAnchor}"`],
  [tinsAnchorPath, tinsAnchor, `anchor_version = "${requiredAnchor}"`],
  [tinsCargoPath, tinsCargo, `solana-program = "=${pinnedProgramCrate}"`],
];

if (tcapAnchor) {
  requiredSnippets.push([tcapAnchorPath, tcapAnchor, `anchor_version = "${requiredAnchor}"`]);
}

if (tcapCargo) {
  requiredSnippets.push([tcapCargoPath, tcapCargo, `anchor-lang = { version = "=0.30.1"`]);
}

for (const [path, body, snippet] of requiredSnippets) {
  if (!body.includes(snippet)) {
    throw new Error(`${path} is missing required deploy pin: ${snippet}`);
  }
}

const forbiddenSnippets = [
  [tsnAnchorPath, tsnAnchor, "solana_version"],
  [tinsAnchorPath, tinsAnchor, "solana_version"],
];

for (const [path, body, snippet] of forbiddenSnippets) {
  if (body.includes(snippet)) {
    throw new Error(
      `${path} must not set ${snippet}.\n` +
      "Anchor can try to auto-install Solana through solana-install when this is set. " +
"TrustLink Pay selects the Devnet sBPF v3 builder explicitly.",
    );
  }
}

const lockfiles = [
  [tsnLockPath, tsnLock],
  [tinsLockPath, tinsLock],
];

if (tcapLock) {
  lockfiles.push([tcapLockPath, tcapLock]);
}

for (const [path, body] of lockfiles) {
  const lockVersion = getCargoLockVersion(body);
  if (lockVersion !== "3") {
    throw new Error(
      `${path} uses Cargo.lock format version ${lockVersion ?? "unknown"}, but Solana/SBF 1.18.x Cargo needs version 3.\n` +
      "Run npm run deploy:lockfiles:stabilize before deploying.",
    );
  }

  const packages = parseCargoLockPackages(body);
  const blake3Versions = packageVersions(packages, "blake3");

  if (hasPackageVersion(packages, "blake3", (version) => version.startsWith("1.8."))) {
    throw new Error(
      `${path} uses blake3 ${blake3Versions.join(", ")}, which currently pulls Rust edition 2024 crates.\n` +
      "Solana/SBF 1.18.x uses Cargo 1.75 and cannot parse those manifests. Pin blake3 to 1.5.5, then run npm run deploy:lockfiles:stabilize.",
    );
  }

  if (hasPackageVersion(packages, "indexmap", (version) => compareVersions(version, "2.3.0") > 0)) {
    throw new Error(
      `${path} uses indexmap ${packageVersions(packages, "indexmap").join(", ")}, but Solana/SBF 1.18.x cannot build newer indexmap crates that require newer Rust/edition support.\n` +
      "Run inside this lockfile's program directory: cargo update -p indexmap --precise 2.3.0",
    );
  }

  if (hasPackageVersion(packages, "borsh", (version) => compareVersions(version, "1.5.7") > 0)) {
    throw new Error(
      `${path} uses borsh ${packageVersions(packages, "borsh").join(", ")}, which requires Rust 1.77+ and breaks Solana/SBF 1.18.x deploy builds.\n` +
      "Run inside this lockfile's program directory: cargo update -p borsh --precise 1.5.7",
    );
  }

  if (hasPackageVersion(packages, "zeroize_derive", (version) => version === "1.5.0")) {
    throw new Error(
      `${path} uses zeroize_derive 1.5.0, which requires Rust edition 2024.\n` +
      "Solana/SBF 1.18.x uses Cargo 1.75. Pin zeroize_derive to 1.4.3, then run npm run deploy:lockfiles:stabilize.",
    );
  }

  if (hasPackageVersion(packages, "proc-macro-crate", (version) => version === "3.5.0")) {
    throw new Error(
      `${path} uses proc-macro-crate 3.5.0, which resolves to toml_edit 0.25.x and toml_parser 1.1.x.\n` +
      "That TOML parser chain requires Rust edition 2024. Pin proc-macro-crate to 3.3.0, then run npm run deploy:lockfiles:stabilize.",
    );
  }

  if (hasPackageVersion(packages, "jobserver", (version) => compareVersions(version, "0.1.34") > 0)) {
    throw new Error(
      `${path} uses jobserver ${packageVersions(packages, "jobserver").join(", ")}, which requires a newer Rust toolchain than Solana/SBF 1.18.x provides.\n` +
      "Run inside this lockfile's program directory: cargo update -p jobserver@0.1.35 --precise 0.1.32",
    );
  }

  if (path === "tsn-protocol/programs/tcap/Cargo.lock" && hasPackageVersion(packages, "rayon", (version) => compareVersions(version, "1.10.0") > 0)) {
    throw new Error(
      `${path} uses rayon ${packageVersions(packages, "rayon").join(", ")}, which is too new for the pinned Anchor/IDL Rust toolchain.\n` +
      "Run inside this lockfile's program directory: cargo update -p rayon --precise 1.10.0",
    );
  }

  if (hasPackageVersion(packages, "toml_parser", (version) => version.startsWith("1."))) {
    throw new Error(
      `${path} uses toml_parser 1.x, which requires Rust edition 2024.\n` +
      "Pin proc-macro-crate to 3.3.0 so Cargo resolves toml_edit 0.22.x without toml_parser.",
    );
  }

  if (hasPackageVersion(packages, "toml_edit", (version) => version.startsWith("0.25."))) {
    throw new Error(
      `${path} uses toml_edit 0.25.x, which pulls toml_parser 1.x and requires Rust edition 2024.\n` +
      "Pin proc-macro-crate to 3.3.0 so Cargo resolves toml_edit 0.22.x.",
    );
  }

  if (path === "tsn-protocol/programs/tcap/Cargo.lock" && hasPackageVersion(packages, "proc-macro2", (version) => compareVersions(version, "1.0.94") > 0)) {
    throw new Error(
      `${path} uses proc-macro2 ${packageVersions(packages, "proc-macro2").join(", ")}; expected 1.0.94 for Anchor 0.30.1 IDL builds.\n` +
      "Run inside this lockfile's program directory: cargo update -p proc-macro2 --precise 1.0.94",
    );
  }
}

const deployCli = process.argv.includes("--build-only") ? undefined : resolveDevnetDeployCli();
console.log(deployCli ? "Solana deploy doctor passed for sBPF v3." : "Solana build checks passed for sBPF v3.");
console.log(`- build toolchain: ${tools.solanaVersion}`);
console.log(`- ${tools.sbfVersion.split("\n")[0]} (${tools.builder})`);
console.log(`- platform-tools ${tools.platform}${tools.buildStd ? " with a source build of the v3 standard library" : ""}`);
if (deployCli) console.log(`- upload CLI: ${deployCli.solanaVersion} (${deployCli.solana})`);
