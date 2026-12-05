import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashProverFile, localProverOptions } from "../../runtime/local-prover-resources.mjs";
import {
  EXIT_PUBLIC_FIELDS, EXIT_PUBLIC_INPUTS, decodeExitProof, encodeExitProof, encodeExitVerifyingKey,
  exitCircuitCommitment, exitVerifyingKeyCommitment,
} from "./proof-format.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const pin = /^[0-9a-f]{64}$/;
const circuit = "hidden_head_tin_exit_v1";
for (const channel of ["log", "error", "warn", "info", "debug"]) console[channel] = () => {};

try {
  const snarkjs = require(path.resolve(directory, "../../hidden_head_v1/node_modules/snarkjs"));
  const verifyOnly = process.argv[2] === "--verify";
  if (process.argv.length !== (verifyOnly ? 3 : 2)) throw new Error("EXIT_PROVER_ARGUMENTS_INVALID");
  const environment = name => {
    const value = process.env["GPRU_TIN_EXIT_" + name];
    if (!value) throw new Error("EXIT_PROVER_NOT_CONFIGURED");
    return value;
  };
  const metadataBytes = await readFile(environment("PROVER_METADATA_PATH"));
  const expectedMetadataHash = environment("PROVER_METADATA_SHA256");
  if (!pin.test(expectedMetadataHash) || sha256(metadataBytes) !== expectedMetadataHash) {
    throw new Error("EXIT_PROVER_METADATA_MISMATCH");
  }
  const metadata = JSON.parse(metadataBytes);
  if (metadata.circuit !== circuit || metadata.curve !== "bn128" || metadata.publicInputs !== EXIT_PUBLIC_INPUTS) {
    throw new Error("EXIT_PROVER_ABI_MISMATCH");
  }
  const artifactPaths = {
    sourceSha256: path.resolve(directory, "../main.circom"),
    primitivesSha256: path.resolve(directory, "../../hidden_head_tin_debit_v1/primitives.circom"),
    verificationKeySha256: path.resolve(environment("VERIFICATION_KEY_PATH")),
  };
  if (!verifyOnly) {
    artifactPaths.r1csSha256 = path.resolve(environment("CIRCUIT_BUILD_DIR"), "main.r1cs");
    artifactPaths.wasmSha256 = path.resolve(environment("CIRCUIT_WASM_PATH"));
    artifactPaths.provingKeySha256 = path.resolve(environment("PROVING_KEY_PATH"));
  }
  const [main, primitives, vkBytes] = await Promise.all([
    readFile(artifactPaths.sourceSha256), readFile(artifactPaths.primitivesSha256), readFile(artifactPaths.verificationKeySha256),
  ]);
  const loaded = { sourceSha256: main, primitivesSha256: primitives, verificationKeySha256: vkBytes };
  for (const [name, file] of Object.entries(artifactPaths)) {
    const expected = metadata[name];
    if (typeof expected !== "string" || !pin.test(expected)
        || (loaded[name] ? sha256(loaded[name]) : await hashProverFile(file)) !== expected) {
      throw new Error("EXIT_PROVER_ARTIFACT_MISMATCH");
    }
  }
  const vk = JSON.parse(vkBytes);
  const verifier = encodeExitVerifyingKey(vk);
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 256 * 1024) throw new Error("EXIT_PROVER_INPUT_TOO_LARGE");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks));
  const { proof, publicSignals } = verifyOnly
    ? decodeExitProof(input)
    : await snarkjs.groth16.fullProve(input, artifactPaths.wasmSha256, artifactPaths.provingKeySha256,
      undefined, localProverOptions.witness, localProverOptions.prover);
  if (publicSignals.length !== EXIT_PUBLIC_INPUTS
      || (!verifyOnly && !EXIT_PUBLIC_FIELDS.every((name, index) => input[name] === publicSignals[index]))
      || !await snarkjs.groth16.verify(vk, publicSignals, proof)) {
    throw new Error("EXIT_LOCAL_PROOF_VERIFICATION_FAILED");
  }
  const output = {
    ...encodeExitProof(proof, publicSignals),
    circuitCommitment: exitCircuitCommitment(main, primitives),
    verifyingKeyCommitment: exitVerifyingKeyCommitment(verifier.bytes),
    verifierBytes: verifier.bytes.toString("hex"),
  };
  process.stdout.write(JSON.stringify(output), () => process.exit(0));
} catch {
  process.stderr.write("GPRU_TIN_EXIT_LOCAL_PROVER_FAILED\n", () => process.exit(1));
}
