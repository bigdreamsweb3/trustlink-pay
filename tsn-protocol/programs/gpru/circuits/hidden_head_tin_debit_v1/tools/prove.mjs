// Private witnesses enter through stdin. Only the public statement and locally
// verified standard Groth16 proof leave this offline development tool.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(root, "../../../../..");
const build = path.join(root, "build/native-tin-debit");
const require = createRequire(import.meta.url);
const snarkjs = require(path.resolve(root, "../hidden_head_v1/node_modules/snarkjs"));
const fields = ["oldGlobalRoot", "newGlobalRoot", "tipRouteRoot", "rootSequence", "deploymentCommitment", "assetId", "validAfterSlot", "expiresAtSlot", "amountCommitment", "authorizationCommitment", "actionCommitment", "nullifier", "memoCommitments", "successorPortfolioRoots", "successorBalanceX", "successorBalanceY", "encryptedBlindingDeltas", "deltaEphemeralPublicX", "deltaEphemeralPublicY"];
const modulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
// WASM assertion diagnostics can bypass a caught exception and include private
// witness values. This dedicated process emits results through stdout.write
// and fixed failures through stderr.write; suppress library console channels.
for (const channel of ["log", "error", "warn", "info", "debug"]) console[channel] = () => {};
function canonical(value) {
  if (Array.isArray(value)) return value.every(canonical);
  if (value && typeof value === "object") return Object.values(value).every(canonical);
  return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) < modulus;
}
try {
  const metadata = JSON.parse(readFileSync(path.join(build, "dev/metadata.json"), "utf8"));
  const artifacts = {
    sourceSha256: path.join(root, "main.circom"), primitivesSha256: path.join(root, "primitives.circom"),
    r1csSha256: path.join(build, "main.r1cs"), wasmSha256: path.join(build, "main_js/main.wasm"),
    provingKeySha256: path.join(build, "dev/tin_debit_dev_only.zkey"),
    verificationKeySha256: path.join(build, "dev/verification_key.json"),
  };
  if (metadata.circuit !== "hidden_head_tin_debit_v1" || metadata.curve !== "bn128" || metadata.publicInputs !== 26) throw new Error();
  for (const [name, file] of Object.entries(artifacts)) {
    if (!/^[0-9a-f]{64}$/.test(metadata[name] ?? "") || hash(file) !== metadata[name]) throw new Error();
  }
  const vk = JSON.parse(readFileSync(artifacts.verificationKeySha256, "utf8"));
  if (vk.protocol !== "groth16" || vk.curve !== "bn128" || vk.nPublic !== 26 || vk.IC?.length !== 27) throw new Error();
  let input;
  const synthetic = process.argv.length === 3 && process.argv[2] === "--synthetic";
  if (synthetic) {
    const python = process.env.GPRU_TIN_DEBIT_PYTHON ?? (process.platform === "win32" ? path.join(workspace, ".venv/Scripts/python.exe") : "python3");
    const native = process.env.GPRU_NATIVE_LIBRARY_PATH ?? path.resolve(root, "../../target/node-native-funded-note/release", process.platform === "win32" ? "tsn_gpru_proof_contract.dll" : "libtsn_gpru_proof_contract.so");
    const result = spawnSync(python, [path.join(root, "offline/export_cases.py")], {
      cwd: root, env: { ...process.env, GPRU_NATIVE_LIBRARY_PATH: native, PYTHONDONTWRITEBYTECODE: "1" },
      encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) throw new Error();
    input = JSON.parse(result.stdout).positive["existing-recipient"];
  } else {
    if (process.argv.length !== 2) throw new Error();
    let bytes = Buffer.alloc(0);
    for await (const chunk of process.stdin) {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 256 * 1024) throw new Error();
    }
    input = JSON.parse(bytes);
  }
  if (!canonical(input)) throw new Error();
  const expected = fields.flatMap(name => input[name]);
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, artifacts.wasmSha256, artifacts.provingKeySha256);
  if (publicSignals.length !== 26 || JSON.stringify(publicSignals) !== JSON.stringify(expected)
      || !await snarkjs.groth16.verify(vk, publicSignals, proof)) throw new Error();
  if (synthetic) {
    let rejected = 0;
    for (const index of Array.from({ length: 26 }, (_, index) => index)) {
      const changed = [...publicSignals];
      changed[index] = ((BigInt(changed[index]) + 1n) % modulus).toString();
      if (await snarkjs.groth16.verify(vk, changed, proof)) throw new Error();
      rejected++;
    }
    const summary = {
      scope: "one synthetic paired transfer; separate local development Groth16 key",
      proofVerified: true, publicInputs: 26, changedPublicStatementsRejected: rejected,
      r1csSha256: metadata.r1csSha256, verificationKeySha256: metadata.verificationKeySha256,
    };
    // These retained fixtures contain proof points and public scalars only.
    writeFileSync(path.join(build, "synthetic-proof.json"), JSON.stringify(proof, null, 2) + "\n");
    writeFileSync(path.join(build, "synthetic-public.json"), JSON.stringify(publicSignals, null, 2) + "\n");
    writeFileSync(path.join(build, "proof-results.json"), JSON.stringify(summary, null, 2) + "\n");
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  } else {
    process.stdout.write(JSON.stringify({ proof, publicSignals }));
  }
  process.exit(0);
} catch {
  process.stderr.write("GPRU_OFFLINE_TRANSFER_PROVER_FAILED\n");
  process.exit(1);
}
