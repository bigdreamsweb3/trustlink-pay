import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tools = path.resolve(root, "../../circuits/hidden_head_v1/node_modules");
const cli = path.join(tools, "circom2/cli.js");
if (!existsSync(cli)) throw new Error("Install the existing pinned hidden-head circuit tools first.");
const build = path.join(root, "build/sender-only");
mkdirSync(build, { recursive: true });
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const sourceSha256 = hash(path.join(root, "main.circom"));
const primitivesSha256 = hash(path.join(root, "primitives.circom"));
const result = spawnSync(process.execPath, [cli, path.join(root, "main.circom"), "--r1cs", "--wasm", "--sym", "--O2", "-l", tools, "-o", build], { cwd: root, stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (hash(path.join(root, "main.circom")) !== sourceSha256 || hash(path.join(root, "primitives.circom")) !== primitivesSha256) throw new Error("Transfer source changed during compilation.");
writeFileSync(path.join(build, "build-info.json"), JSON.stringify({ sourceSha256, primitivesSha256,
  r1csSha256: hash(path.join(build, "main.r1cs")), wasmSha256: hash(path.join(build, "main_js/main.wasm")) }, null, 2) + "\n");
