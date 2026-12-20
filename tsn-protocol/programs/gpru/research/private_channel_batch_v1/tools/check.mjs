import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildCustodyFixtures } from "./custody-fixtures.mjs";
import { buildFixtures } from "./fixtures.mjs";
import { digestBurnMemo, digestPublishedBatch } from "./receipts.mjs";

const { values } = parseArgs({ options: { ptau: { type: "string" } } });
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const circuits = resolve(root, "../../circuits");
const tools = join(circuits, "hidden_head_v1", "node_modules");
const compiler = join(tools, "circom2", "cli.js");
const snarkjs = join(tools, "snarkjs", "build", "cli.cjs");

const scratchRoot = join(root, "build");
mkdirSync(scratchRoot, { recursive: true });
assert.equal(realpathSync(scratchRoot), scratchRoot, "Unexpected redirected build directory");
const scratch = mkdtempSync(join(scratchRoot, "check-"));

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function requireSuccess(result, label) {
  if (result.status !== 0) {
    throw new Error(label + " failed\n" + result.stdout + result.stderr);
  }
  if (result.stdout.trim()) console.log(result.stdout.trim());
}

function writeJson(directory, name, value) {
  const file = join(directory, name + ".json");
  writeFileSync(file, JSON.stringify(value) + "\n");
  return file;
}

function prove(directory, r1cs, witness, expectedPublic, changedPublic) {
  const initial = join(directory, "development-initial.zkey");
  const key = join(directory, "development.zkey");
  const verificationKey = join(directory, "verification-key.json");
  const proof = join(directory, "proof.json");
  const publicFile = join(directory, "public.json");
  requireSuccess(run(snarkjs, ["groth16", "setup", r1cs, resolve(values.ptau), initial]), "Development setup");
  requireSuccess(run(snarkjs, [
    "zkey", "contribute", initial, key, "--name=synthetic batch experiment", "-e=" + randomBytes(32).toString("hex"),
  ]), "Development contribution");
  requireSuccess(run(snarkjs, ["zkey", "export", "verificationkey", key, verificationKey]), "Verification key export");
  requireSuccess(run(snarkjs, ["groth16", "prove", key, witness, proof, publicFile]), "Groth16 proof");
  assert.deepEqual(JSON.parse(readFileSync(publicFile, "utf8")), expectedPublic);
  const verified = run(snarkjs, ["groth16", "verify", verificationKey, publicFile, proof]);
  requireSuccess(verified, "Groth16 verification");
  assert.match(verified.stdout, /OK!/);

  for (const [name, publicValues] of Object.entries(changedPublic)) {
    assert.notDeepEqual(publicValues, expectedPublic);
    const result = run(snarkjs, [
      "groth16", "verify", verificationKey, writeJson(directory, name, publicValues), proof,
    ]);
    assert.notEqual(result.status, 0, name + " accepted");
    assert.match(result.stdout + result.stderr, /invalid proof/i, name + " verifier failed unexpectedly");
    console.log("Proof rejected " + name);
  }
}

function checkCircuit(entry, label, { input, expectedPublic, invalid, changedPublic }) {
  const directory = join(scratch, entry);
  mkdirSync(directory);
  const r1cs = join(directory, entry + ".r1cs");
  const wasm = join(directory, entry + "_js", entry + ".wasm");
  const calculator = join(directory, entry + "_js", "generate_witness.js");

  function calculate(name, witnessInput) {
    const witness = join(directory, name + ".wtns");
    return {
      witness,
      result: run(calculator, [wasm, writeJson(directory, name, witnessInput), witness]),
    };
  }

  requireSuccess(run(compiler, [
    join(root, entry + ".circom"), "--r1cs", "--wasm", "--O2",
    "-l", circuits, "-l", tools, "-o", directory,
  ]), "Circom compile for " + label);
  const valid = calculate("valid", input);
  requireSuccess(valid.result, "Valid witness for " + label);
  requireSuccess(run(snarkjs, ["wtns", "check", r1cs, valid.witness]), "R1CS witness check");
  const exported = join(directory, "witness.json");
  requireSuccess(run(snarkjs, ["wtns", "export", "json", valid.witness, exported]), "Public signal extraction");
  assert.deepEqual(JSON.parse(readFileSync(exported, "utf8")).slice(1, 1 + expectedPublic.length), expectedPublic);
  console.log("Accepted " + label);

  for (const [name, witnessInput] of Object.entries(invalid)) {
    assert.match(name, /^[a-z0-9-]+$/);
    const { result } = calculate(name, witnessInput);
    assert.notEqual(result.status, 0, name + " accepted");
    assert.match(result.stdout + result.stderr, /assert failed|constraint.*(fail|doesn.t match)/i, name + " calculator failed unexpectedly");
    console.log("Witness rejected " + name);
  }

  if (values.ptau) prove(directory, r1cs, valid.witness, expectedPublic, changedPublic);
}

try {
  const publication = { scope: 1n, asset: 1n, firstSequence: 1n };
  assert.throws(() => digestPublishedBatch({ ...publication, records: [] }), /two ordered transfer receipts/);
  const incomplete = { intentCommitment: 1n, memos: [Buffer.from("synthetic")] };
  assert.throws(() => digestPublishedBatch({ ...publication, records: [incomplete, incomplete] }), /two ordered Memo/);
  assert.throws(() => digestBurnMemo(new Uint8Array()), /nonempty byte string/);
  console.log("Public receipt encoding rejected missing receipts and Memos");

  const { alteredMemoPublic, reorderedPublic, ...transferFixtures } = buildFixtures();
  checkCircuit("main", "two sequential single-asset transfers and their ordered receipt digest", {
    ...transferFixtures,
    changedPublic: {
      "changed-memo": alteredMemoPublic,
      "reordered-receipts": reorderedPublic,
    },
  });
  checkCircuit("custody", "one funded mint, two transfers and one signed burn", buildCustodyFixtures());
} finally {
  if (dirname(realpathSync(scratch)) === scratchRoot) rmSync(scratch, { recursive: true, force: true });
}
