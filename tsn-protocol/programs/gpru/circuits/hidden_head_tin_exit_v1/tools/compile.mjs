import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const circuits = path.dirname(root);
const dependencies = path.join(circuits, "hidden_head_v1/node_modules");
const compilerWasm = path.join(dependencies, "circom2/circom.wasm");
if (!existsSync(compilerWasm)) throw new Error("Install the pinned hidden-head circuit dependencies first.");

const build = path.join(root, "build/native-tin-exit");
const source = path.join(root, "main.circom");
const primitives = path.join(circuits, "hidden_head_tin_debit_v1/primitives.circom");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const sourceSha256 = sha256(source);
const primitivesSha256 = sha256(primitives);
mkdirSync(build, { recursive: true });

const native = process.env.GPRU_TIN_EXIT_CIRCOM_EXECUTABLE;
const compiler = { implementation: native ? "native" : "circom2", version: "2.1.9" };
if (native) {
  const version = spawnSync(native, ["--version"], { encoding: "utf8" });
  const pin = process.env.GPRU_TIN_EXIT_CIRCOM_SHA256;
  if (version.status !== 0 || version.stdout.trim() !== "circom compiler 2.1.9"
      || !/^[0-9a-f]{64}$/.test(pin ?? "") || sha256(native) !== pin) {
    throw new Error("TIN_EXIT_NATIVE_COMPILER_PIN_MISMATCH");
  }
  compiler.executableSha256 = pin;
  const result = spawnSync(native, [
    source, "--r1cs", "--wasm", "--sym", "--O2", "-l", circuits, "-l", dependencies, "-o", build,
  ], { cwd: circuits, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
} else {
  const { WASI } = await import("node:wasi");
  const wasi = new WASI({
    version: "preview1",
    args: [
      "circom2", "/circuits/hidden_head_tin_exit_v1/main.circom", "--r1cs", "--wasm", "--sym", "--O2",
      "-l", "/circuits", "-l", "/dependencies", "-o", "/build",
    ],
    preopens: { "/circuits": circuits, "/dependencies": dependencies, "/build": build },
  });
  const module = await WebAssembly.compile(readFileSync(compilerWasm));
  const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
  const status = wasi.start(instance);
  if (status !== 0) process.exit(status);
}
if (sha256(source) !== sourceSha256 || sha256(primitives) !== primitivesSha256) {
  throw new Error("Circuit source changed during compilation.");
}
const manifest = {
  sourceSha256,
  primitivesSha256,
  compiler,
  r1csSha256: sha256(path.join(build, "main.r1cs")),
  wasmSha256: sha256(path.join(build, "main_js/main.wasm")),
};
writeFileSync(path.join(build, "build-info.json"), `${JSON.stringify(manifest, null, 2)}\n`);
