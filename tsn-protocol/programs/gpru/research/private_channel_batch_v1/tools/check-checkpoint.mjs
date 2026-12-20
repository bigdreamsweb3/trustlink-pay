import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildCheckpointFixtures } from "./checkpoint-fixtures.mjs";
import { digestCheckpointMemos, digestCheckpointReceipts } from "./checkpoint-receipts.mjs";

const { values } = parseArgs({ options: { ptau: { type: "string" }, keep: { type: "boolean" } } });
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const circuits = resolve(root, "../../circuits");
const tools = join(circuits, "hidden_head_v1", "node_modules");
const compiler = join(tools, "circom2", "cli.js");
const snarkjs = join(tools, "snarkjs", "build", "cli.cjs");
const buildRoot = join(root, "build");
mkdirSync(buildRoot, { recursive: true });
assert.equal(realpathSync(buildRoot), buildRoot, "Unexpected redirected build directory");
const directory = mkdtempSync(join(buildRoot, "checkpoint-"));
console.log("Checkpoint artifacts " + directory);
const r1cs = join(directory, "checkpoint.r1cs");
const wasm = join(directory, "checkpoint_js", "checkpoint.wasm");
const calculator = join(directory, "checkpoint_js", "generate_witness.js");

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function success(result, operation) {
  assert.equal(result.status, 0, operation + " failed\n" + result.stdout + result.stderr);
  if (result.stdout.trim()) console.log(result.stdout.trim());
}

function writeJson(name, value) {
  const file = join(directory, name + ".json");
  writeFileSync(file, JSON.stringify(value) + "\n");
  return file;
}

function calculate(name, input) {
  const witness = join(directory, name + ".wtns");
  const inputFile = writeJson(name, input);
  const started = performance.now();
  const result = run(calculator, [wasm, inputFile, witness]);
  return { witness, result, seconds: ((performance.now() - started) / 1000).toFixed(2) };
}

function prove(witnesses, changedPublic) {
  const initial = join(directory, "development-initial.zkey");
  const key = join(directory, "development.zkey");
  const verificationKey = join(directory, "verification-key.json");
  success(run(snarkjs, ["groth16", "setup", r1cs, resolve(values.ptau), initial]), "Development setup");
  success(run(snarkjs, [
    "zkey", "contribute", initial, key, "--name=synthetic checkpoint experiment", "-e=" + randomBytes(32).toString("hex"),
  ]), "Development contribution");
  success(run(snarkjs, ["zkey", "export", "verificationkey", key, verificationKey]), "Verification key export");

  let burnProof;
  for (const name of ["deposit-only", "transfer-only", "withdrawal-only"]) {
    const { witness, expectedPublic } = witnesses.get(name);
    const proof = join(directory, name + "-proof.json");
    const publicFile = join(directory, name + "-public.json");
    const started = performance.now();
    const result = run(snarkjs, ["groth16", "prove", key, witness, proof, publicFile]);
    const seconds = ((performance.now() - started) / 1000).toFixed(2);
    success(result, name + " Groth16 proof");
    assert.deepEqual(JSON.parse(readFileSync(publicFile, "utf8")), expectedPublic);
    const verified = run(snarkjs, ["groth16", "verify", verificationKey, publicFile, proof]);
    success(verified, name + " Groth16 verification");
    assert.match(verified.stdout, /OK!/);
    console.log(`Proved ${name} in ${seconds}s`);
    if (name === "withdrawal-only") burnProof = proof;
  }

  for (const [name, publicValues] of Object.entries(changedPublic)) {
    const result = run(snarkjs, ["groth16", "verify", verificationKey, writeJson(name, publicValues), burnProof]);
    assert.notEqual(result.status, 0, name + " accepted");
    assert.match(result.stdout + result.stderr, /invalid proof/i, name + " verifier failed unexpectedly");
    console.log("Proof rejected " + name);
  }
}

try {
  success(run(compiler, [
    join(root, "checkpoint.circom"), "--r1cs", "--wasm", "--O2", "-l", circuits, "-l", tools, "-o", directory,
  ]), "Checkpoint compilation");
  assert.throws(() => digestCheckpointMemos([]), /two ordered/);
  assert.throws(() => digestCheckpointMemos([new Uint8Array(128), new Uint8Array(127)]), /exactly 128/);
  assert.throws(() => digestCheckpointReceipts({ scope: 1n, asset: 1n, firstSequence: 0n, records: [] }), /two ordered/);

  const { valid, invalid, changedPublic } = buildCheckpointFixtures();
  const witnesses = new Map();
  for (const [name, { input, expectedPublic }] of Object.entries(valid)) {
    const { witness, result, seconds } = calculate(name, input);
    success(result, name + " witness");
    success(run(snarkjs, ["wtns", "check", r1cs, witness]), name + " R1CS witness check");
    const exported = join(directory, name + "-witness.json");
    success(run(snarkjs, ["wtns", "export", "json", witness, exported]), name + " public signal extraction");
    assert.deepEqual(JSON.parse(readFileSync(exported, "utf8")).slice(1, 1 + expectedPublic.length), expectedPublic);
    witnesses.set(name, { witness, expectedPublic });
    console.log(`Accepted ${name} with ${seconds}s witness generation`);
  }

  for (const [name, input] of Object.entries(invalid)) {
    const { result } = calculate(name, input);
    assert.notEqual(result.status, 0, name + " accepted");
    assert.match(result.stdout + result.stderr, /assert failed|constraint.*(fail|doesn.t match)/i, name + " calculator failed unexpectedly");
    console.log("Witness rejected " + name);
  }
  if (values.ptau) prove(witnesses, changedPublic);
} finally {
  if (!values.keep && dirname(realpathSync(directory)) === buildRoot) rmSync(directory, { recursive: true, force: true });
}
