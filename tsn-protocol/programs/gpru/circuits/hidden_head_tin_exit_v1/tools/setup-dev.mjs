import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashProverFile } from "../../runtime/local-prover-resources.mjs";
import { encodeExitVerifyingKey, EXIT_PUBLIC_INPUTS } from "./proof-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const resources = fileURLToPath(new URL("../../runtime/local-prover-resources.mjs", import.meta.url));
const tools = createRequire(new URL("../../hidden_head_v1/package.json", import.meta.url));
const cli = fileURLToPath(new URL("../../hidden_head_v1/node_modules/snarkjs/build/cli.cjs", import.meta.url));
const [ptauFlag, ptauPath, pinFlag, pin, ...extra] = process.argv.slice(2);
if (ptauFlag !== "--ptau" || !ptauPath || pinFlag !== "--ptau-sha256" || !/^[a-f0-9]{64}$/.test(pin ?? "") || extra.length) {
  throw new Error("Usage: setup-dev.mjs --ptau <prepared-development.ptau> --ptau-sha256 <reviewed-sha256>");
}

const ptau = path.resolve(ptauPath);
const build = path.join(root, "build/native-tin-exit");
const r1cs = path.join(build, "main.r1cs");
const pins = {
  sourceSha256: path.join(root, "main.circom"),
  primitivesSha256: path.resolve(root, "../hidden_head_tin_debit_v1/primitives.circom"),
  r1csSha256: r1cs,
  wasmSha256: path.join(build, "main_js/main.wasm"),
};
const manifest = JSON.parse(await readFile(path.join(build, "build-info.json"), "utf8"));
const hashes = {};
for (const [name, file] of Object.entries(pins)) {
  hashes[name] = await hashProverFile(file);
  if (hashes[name] !== manifest[name]) throw new Error(`EXIT_BUILD_PIN_MISMATCH ${name}`);
}
if (await hashProverFile(ptau) !== pin) throw new Error("EXIT_PTAU_PIN_MISMATCH");

function run(label, args) {
  console.log(`[TIN exit development setup] ${label}`);
  const result = spawnSync(process.execPath, ["--import", resources, cli, ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`EXIT_DEVELOPMENT_SETUP_FAILED ${label} ${result.status ?? result.signal}`);
}

run("Verify the prepared Powers of Tau transcript", ["powersoftau", "verify", ptau]);
const dev = path.join(build, "dev");
await mkdir(dev, { recursive: true });
const output = await mkdtemp(path.join(dev, "exit-"));
const initial = path.join(output, "tin_exit_initial.zkey");
const zkey = path.join(output, "tin_exit_dev_only.zkey");
const vk = path.join(output, "verification_key.json");
console.log(`[TIN exit development setup] Artifact directory ${output}`);
run("Generate the exit-specific initial key", ["groth16", "setup", r1cs, ptau, initial]);
console.log("[TIN exit development setup] Contribute local development entropy");
await tools("snarkjs").zKey.contribute(initial, zkey, "TIN EXIT OFFLINE DEVELOPMENT ONLY", randomBytes(32).toString("hex"));
run("Verify the contributed key against the exit R1CS-derived initial key", ["zkvi", initial, ptau, zkey]);
run("Export the exit verification key", ["zkey", "export", "verificationkey", zkey, vk]);
encodeExitVerifyingKey(JSON.parse(await readFile(vk, "utf8")));
const metadata = path.join(output, "metadata.json");
await writeFile(metadata, JSON.stringify({
  profile: "OFFLINE DEVELOPMENT ONLY; NOT A PRODUCTION CEREMONY",
  circuit: "hidden_head_tin_exit_v1", curve: "bn128", publicInputs: EXIT_PUBLIC_INPUTS, compiler: manifest.compiler,
  ...hashes, powersOfTauSha256: pin, provingKeySha256: await hashProverFile(zkey), verificationKeySha256: await hashProverFile(vk),
  snarkjs: JSON.parse(await readFile(path.join(path.dirname(cli), "../package.json"), "utf8")).version,
}, null, 2) + "\n", { flag: "wx" });
console.log(`[TIN exit development setup] Metadata SHA-256 ${await hashProverFile(metadata)}`);
process.exit(0);
