import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "build/native-tin-debit");
const output = path.join(build, "dev");
const tools = path.resolve(root, "../hidden_head_v1/node_modules");
const resume = process.argv[4] === "--verify-existing";
if (![4, 5].includes(process.argv.length) || process.argv[2] !== "--ptau" || (process.argv.length === 5 && !resume)) {
  throw new Error("Usage: setup-dev.mjs --ptau <prepared-development.ptau> [--verify-existing]");
}
const ptau = path.resolve(process.argv[3]);
const r1cs = path.join(build, "main.r1cs");
const metadataPath = path.join(output, "metadata.json");
const initialKey = path.join(output, "tin_debit_initial.zkey");
const provingKey = path.join(output, "tin_debit_dev_only.zkey");
const verificationKey = path.join(output, "verification_key.json");
if (!existsSync(ptau) || !existsSync(r1cs)) throw new Error("Compile the transfer circuit and supply an existing prepared Ptau.");
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const manifest = JSON.parse(readFileSync(path.join(build, "build-info.json"), "utf8"));
const pins = { sourceSha256: path.join(root, "main.circom"), primitivesSha256: path.join(root, "primitives.circom"),
  r1csSha256: r1cs, wasmSha256: path.join(build, "main_js/main.wasm") };
if (!Object.entries(pins).every(([name, file]) => manifest[name] === hash(file))) throw new Error("TIN-Debit build does not match the current sources; compile again before setup.");
if (resume && (!existsSync(initialKey) || !existsSync(provingKey) || existsSync(metadataPath) || existsSync(verificationKey))) {
  throw new Error("TIN-Debit resume requires the preserved initial/contributed keys and no completed metadata or verification-key export.");
}
if (!resume && [metadataPath, initialKey, provingKey, verificationKey].some(existsSync)) {
  throw new Error("TIN-Debit development artifacts already exist; preserve this set. Select a fresh artifact directory for another setup.");
}
mkdirSync(output, { recursive: true });
function run(args, label) {
  console.log(`[TIN-Debit development setup] ${label}`);
  const result = spawnSync(process.execPath, [path.join(tools, "snarkjs/build/cli.cjs"), ...args], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`TIN-Debit development setup failed at: ${label}; exit=${result.status}; signal=${result.signal ?? "none"}`);
}
run(["powersoftau", "verify", ptau], "Verify the supplied prepared Powers of Tau");
const initialCheckPath = path.join(output, "initial-check.json");
const initialPins = { r1csSha256: hash(r1cs), powersOfTauSha256: hash(ptau), initialKeySha256: resume ? hash(initialKey) : null };
let initialChecked = false;
if (resume && existsSync(initialCheckPath)) {
  const prior = JSON.parse(readFileSync(initialCheckPath, "utf8"));
  initialChecked = Object.entries(initialPins).every(([name, value]) => prior[name] === value)
    && typeof prior.checkedInitialPath === "string" && hash(prior.checkedInitialPath) === initialPins.initialKeySha256;
  if (!initialChecked) throw new Error("TIN_DEBIT_INITIAL_CHECK_PIN_MISMATCH");
}
if (resume && !initialChecked) {
  // Recompute to a new disk file rather than snarkjs verify-r1cs's large
  // in-memory initial key. Never overwrite the preserved ceremony outputs.
  const checkedInitial = path.join(output, `tin_debit_check_${randomBytes(8).toString("hex")}.zkey`);
  run(["groth16", "setup", r1cs, ptau, checkedInitial], "Recompute the initial key from the pinned R1CS on disk");
  if (hash(checkedInitial) !== hash(initialKey)) throw new Error("TIN_DEBIT_INITIAL_KEY_R1CS_MISMATCH");
  writeFileSync(initialCheckPath, JSON.stringify({ ...initialPins, checkedInitialPath: checkedInitial }, null, 2) + "\n", {flag:"wx"});
} else if (!resume) {
  run(["groth16", "setup", r1cs, ptau, initialKey], "Create the separate circuit-specific development key");
  run(["zkey", "contribute", initialKey, provingKey, "--name=TIN-DEBIT OFFLINE DEVELOPMENT ONLY", `--entropy=${randomBytes(32).toString("hex")}`], "Contribute local circuit-specific development entropy");
}
run(["zkvi", initialKey, ptau, provingKey], "Verify the contributed key against the R1CS-derived disk key and Ptau");
run(["zkey", "export", "verificationkey", provingKey, verificationKey], "Export the separate TIN-Debit verification key");
const vk = JSON.parse(readFileSync(verificationKey, "utf8"));
if (vk.protocol !== "groth16" || vk.curve !== "bn128" || vk.nPublic !== 26 || vk.IC?.length !== 27) {
  throw new Error("TIN-Debit verification key does not match the twenty-six-input offline statement.");
}
const metadata = {
  profile: "OFFLINE DEVELOPMENT ONLY; NOT A PRODUCTION CEREMONY",
  circuit: "hidden_head_tin_debit_v1", curve: "bn128", publicInputs: 26, compiler: manifest.compiler,
  sourceSha256: hash(path.join(root, "main.circom")), primitivesSha256: hash(path.join(root, "primitives.circom")),
  r1csSha256: hash(r1cs), wasmSha256: hash(path.join(build, "main_js/main.wasm")),
  provingKeySha256: hash(provingKey), verificationKeySha256: hash(verificationKey), powersOfTauSha256: hash(ptau),
  tools: Object.fromEntries(["circom2", "circomlib", "snarkjs"].map(name => [name, JSON.parse(readFileSync(path.join(tools, name, "package.json"), "utf8")).version])),
};
writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n", { flag: "wx" });
console.log("Separate TIN-Debit development artifacts verified. Unsigned public enrollment export is a separate offline command.");
