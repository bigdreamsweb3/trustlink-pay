import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "build/sender-only");
const output = path.join(build, "dev");
const tools = path.resolve(root, "../../circuits/hidden_head_v1/node_modules");
if (process.argv.length !== 4 || process.argv[2] !== "--ptau") {
  throw new Error("Usage: setup-dev.mjs --ptau <existing prepared development Powers of Tau file>");
}
const ptau = path.resolve(process.argv[3]);
const r1cs = path.join(build, "main.r1cs");
const metadataPath = path.join(output, "metadata.json");
const initialKey = path.join(output, "transfer_initial.zkey");
const provingKey = path.join(output, "transfer_dev_only.zkey");
const verificationKey = path.join(output, "verification_key.json");
if (!existsSync(ptau) || !existsSync(r1cs)) throw new Error("Compile the transfer circuit and supply an existing prepared Ptau.");
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const manifest = JSON.parse(readFileSync(path.join(build, "build-info.json"), "utf8"));
const pins = { sourceSha256: path.join(root, "main.circom"), primitivesSha256: path.join(root, "primitives.circom"),
  r1csSha256: r1cs, wasmSha256: path.join(build, "main_js/main.wasm") };
if (!Object.entries(pins).every(([name, file]) => manifest[name] === hash(file))) throw new Error("Transfer build does not match the current sources; compile again before setup.");
if ([metadataPath, initialKey, provingKey, verificationKey].some(existsSync)) {
  throw new Error("Transfer development artifacts already exist; preserve this set. Use a fresh experiment directory for another setup.");
}
mkdirSync(output, { recursive: true });
function run(args, label) {
  console.log(`[transfer development setup] ${label}`);
  const result = spawnSync(process.execPath, [path.join(tools, "snarkjs/build/cli.cjs"), ...args], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Transfer development setup failed at: ${label}`);
}
run(["powersoftau", "verify", ptau], "Verify the supplied prepared Powers of Tau");
run(["groth16", "setup", r1cs, ptau, initialKey], "Create the separate circuit-specific development key");
run(["zkey", "contribute", initialKey, provingKey, "--name=TRANSFER OFFLINE DEVELOPMENT ONLY", `--entropy=${randomBytes(32).toString("hex")}`], "Contribute local circuit-specific development entropy");
run(["zkey", "verify", r1cs, ptau, provingKey], "Verify the key against this R1CS and Ptau");
run(["zkey", "export", "verificationkey", provingKey, verificationKey], "Export the separate transfer verification key");
const vk = JSON.parse(readFileSync(verificationKey, "utf8"));
if (vk.protocol !== "groth16" || vk.curve !== "bn128" || vk.nPublic !== 20 || vk.IC?.length !== 21) {
  throw new Error("Transfer verification key does not match the twenty-input offline statement.");
}
const metadata = {
  profile: "OFFLINE DEVELOPMENT ONLY; NOT A PRODUCTION CEREMONY",
  circuit: "hidden_head_transfer_v1", curve: "bn128", publicInputs: 20,
  sourceSha256: hash(path.join(root, "main.circom")), primitivesSha256: hash(path.join(root, "primitives.circom")),
  r1csSha256: hash(r1cs), wasmSha256: hash(path.join(build, "main_js/main.wasm")),
  provingKeySha256: hash(provingKey), verificationKeySha256: hash(verificationKey), powersOfTauSha256: hash(ptau),
  tools: Object.fromEntries(["circom2", "circomlib", "snarkjs"].map(name => [name, JSON.parse(readFileSync(path.join(tools, name, "package.json"), "utf8")).version])),
};
writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n", { flag: "wx" });
console.log("Separate transfer development artifacts verified. No on-chain verifier initializer is exported.");
