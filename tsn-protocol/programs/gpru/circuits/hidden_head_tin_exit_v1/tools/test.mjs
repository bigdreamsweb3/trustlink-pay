import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_PUBLIC_FIELDS as publicFields } from "./proof-format.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(root, "../../../../..");
const dependencies = path.resolve(root, "../hidden_head_v1/node_modules");
const build = path.join(root, "build/native-tin-exit");
const wasm = path.join(build, "main_js/main.wasm");
const r1cs = path.join(build, "main.r1cs");
const require = createRequire(import.meta.url);
const snarkjs = require(path.join(dependencies, "snarkjs"));
const { readR1cs } = require(path.join(dependencies, "r1csfile"));

const quiet = { info() {}, warn() {} };

function readCases() {
  const python = process.env.GPRU_TIN_EXIT_PYTHON
    ?? (process.platform === "win32" ? path.join(workspace, ".venv/Scripts/python.exe") : "python3");
  const libraryFile = process.platform === "win32" ? "tsn_gpru_proof_contract.dll" : "libtsn_gpru_proof_contract.so";
  const native = process.env.GPRU_NATIVE_LIBRARY_PATH
    ?? path.resolve(root, "../../target/node-native-funded-note/release", libraryFile);
  const cases = spawnSync(python, [path.join(root, "tools/witness_cases.py")], {
    encoding: "utf8",
    env: { ...process.env, GPRU_NATIVE_LIBRARY_PATH: native, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (cases.error) throw cases.error;
  if (cases.status !== 0) throw new Error(`Synthetic witness construction failed.\n${cases.stderr}`);
  return JSON.parse(cases.stdout);
}

async function test() {
  const manifest = JSON.parse(readFileSync(path.join(build, "build-info.json"), "utf8"));
  const pins = {
    sourceSha256: path.join(root, "main.circom"),
    primitivesSha256: path.resolve(root, "../hidden_head_tin_debit_v1/primitives.circom"),
    r1csSha256: r1cs,
    wasmSha256: wasm,
  };
  for (const [name, file] of Object.entries(pins)) {
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), manifest[name], `Stale build: ${name}`);
  }
  const header = await readR1cs(r1cs, { loadConstraints: false, loadCustomGates: false, singleThread: true });
  assert.equal(header.nPubInputs, publicFields.length);
  assert.equal(header.nOutputs, 0);

  const cases = readCases();
  for (const [label, witness] of Object.entries(cases.positive)) {
    const output = { type: "mem" };
    await snarkjs.wtns.calculate(witness, wasm, output);
    assert.equal(await snarkjs.wtns.check(r1cs, output, quiet), true, `R1CS rejected ${label}`);
    const wires = await snarkjs.wtns.exportJson(output);
    assert.deepEqual(wires.slice(1, 1 + publicFields.length).map(String), publicFields.map(field => witness[field]));
    console.log(`R1CS accepted ${label}`);
  }
  for (const [label, witness] of Object.entries(cases.negative)) {
    const output = { type: "mem" };
    try {
      await snarkjs.wtns.calculate(witness, wasm, output);
    } catch (error) {
      if (!/^(?:Error: )?Assert Failed\. .*Error in template/s.test(error.message)) throw error;
      console.log(`WASM rejected ${label}`);
      continue;
    }
    assert.equal(await snarkjs.wtns.check(r1cs, output, quiet), false, `R1CS accepted ${label}`);
    console.log(`R1CS rejected ${label}`);
  }
  console.log(`Verified the order of ${publicFields.length} public inputs against ${header.nConstraints} R1CS constraints.`);
}

try {
  await test();
  // snarkjs/ffjavascript retain worker pools after checking a witness.
  process.stdout.write("", () => process.exit(0));
} catch (error) {
  process.stderr.write(`${error.stack}\n`, () => process.exit(1));
}
