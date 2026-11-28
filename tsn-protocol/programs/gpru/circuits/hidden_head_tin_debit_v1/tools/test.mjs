import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(root, "../../../../..");
const require = createRequire(import.meta.url);
const snarkjs = require(path.resolve(root, "../hidden_head_v1/node_modules/snarkjs"));
const python = process.env.GPRU_TIN_DEBIT_PYTHON ?? (process.platform === "win32" ? path.join(workspace, ".venv/Scripts/python.exe") : "python3");
const native = process.env.GPRU_NATIVE_LIBRARY_PATH ?? path.resolve(root, "../../target/node-native-funded-note/release", process.platform === "win32" ? "tsn_gpru_proof_contract.dll" : "libtsn_gpru_proof_contract.so");
const env = { ...process.env, GPRU_NATIVE_LIBRARY_PATH: native, PYTHONDONTWRITEBYTECODE: "1" };
if (!existsSync(native)) throw new Error("Provide GPRU_NATIVE_LIBRARY_PATH for the current native Poseidon library.");
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, env, maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Transfer offline subprocess failed; inspect its scoped test output.");
  return result.stdout;
}
run(python, ["-m", "unittest", "discover", "-s", path.join(root, "offline"), "-p", "test_*.py", "-v"], { stdio: "inherit" });
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const pins = { sourceSha256: path.join(root, "main.circom"), primitivesSha256: path.join(root, "primitives.circom"),
  r1csSha256: path.join(root, "build/native-tin-debit/main.r1cs"), wasmSha256: path.join(root, "build/native-tin-debit/main_js/main.wasm") };
let fresh = false;
try {
  const manifest = JSON.parse(readFileSync(path.join(root, "build/native-tin-debit/build-info.json"), "utf8"));
  fresh = Object.entries(pins).every(([name, file]) => manifest[name] === hash(file));
} catch { /* A missing or mismatched build is compiled below. */ }
if (!fresh) run(process.execPath, [path.join(root, "tools/compile.mjs")], { stdio: "inherit" });
const cases = JSON.parse(run(python, [path.join(root, "offline/export_cases.py")], { encoding: "utf8" }));
const modulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
function canonical(value) {
  if (Array.isArray(value)) return value.every(canonical);
  if (value && typeof value === "object") return Object.values(value).every(canonical);
  return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) < modulus;
}
const wasm = path.join(root, "build/native-tin-debit/main_js/main.wasm");
const r1cs = path.join(root, "build/native-tin-debit/main.r1cs");
let accepted = 0, rejected = 0;
for (const [label, witness] of Object.entries(cases.positive)) {
  if (!canonical(witness)) throw new Error(`Noncanonical synthetic positive case: ${label}`);
  const output = { type: "mem" };
  await snarkjs.wtns.calculate(witness, wasm, output);
  if (!await snarkjs.wtns.check(r1cs, output)) throw new Error(`R1CS rejected positive case: ${label}`);
  accepted++;
  console.log(`R1CS accepted: ${label}`);
}
for (const [label, witness] of Object.entries(cases.negative)) {
  let failed = !canonical(witness);
  if (!failed) {
    // WASM diagnostics can include private input values. Only named synthetic
    // outcomes are printed, using the same sanitized boundary as the prover.
    const originalError = console.error;
    const originalLog = console.log;
    try {
      console.error = () => {};
      console.log = () => {};
      const output = { type: "mem" };
      await snarkjs.wtns.calculate(witness, wasm, output);
      failed = !await snarkjs.wtns.check(r1cs, output);
    } catch {
      failed = true;
    } finally {
      console.error = originalError;
      console.log = originalLog;
    }
  }
  if (!failed) throw new Error(`Circuit accepted tampering: ${label}`);
  rejected++;
  console.log(`R1CS rejected: ${label}`);
}
const summary = {
  scope: "synthetic offline owner approval, witness generation and R1CS constraints",
  publicInputs: 26, positiveWitnesses: accepted, rejectedMutations: rejected,
  sourceSha256: hash(path.join(root, "main.circom")), primitivesSha256: hash(path.join(root, "primitives.circom")),
  r1csSha256: hash(r1cs), wasmSha256: hash(wasm),
};
writeFileSync(path.join(root, "build/native-tin-debit/test-results.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
// snarkjs/ffjavascript worker pools otherwise keep the offline process alive.
process.exit(0);
