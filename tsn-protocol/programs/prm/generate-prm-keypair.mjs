import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInWsl } from "./run-in-wsl.mjs";

runInWsl();

// The script's work starts here.

const keypairPath = fileURLToPath(
  new URL("./prm-devnet-keypair.json", import.meta.url),
);

function readPublicKey(path) {
  return execFileSync("solana-keygen", ["pubkey", path], {
    encoding: "utf8",
  }).trim();
}

function generatePrmKeypair() {
  if (existsSync(keypairPath)) {
    const publicKey = readPublicKey(keypairPath);
    if (!publicKey.startsWith("prm")) {
      throw new Error(`Existing keypair has a different prefix: ${publicKey}`);
    }
    return publicKey;
  }

  process.umask(0o077);
  const tempDir = mkdtempSync(join(tmpdir(), "tsn-prm-keygen-"));

  try {
    execFileSync("solana-keygen", ["grind", "--starts-with", "prm:1"], {
      cwd: tempDir,
      stdio: "inherit",
    });

    const files = readdirSync(tempDir).filter((name) => name.endsWith(".json"));
    if (files.length !== 1) {
      throw new Error("Expected exactly one generated keypair.");
    }

    const generatedPath = join(tempDir, files[0]);
    const publicKey = readPublicKey(generatedPath);
    if (!publicKey.startsWith("prm") || files[0] !== `${publicKey}.json`) {
      throw new Error("The generated keypair does not match the requested prefix.");
    }

    copyFileSync(generatedPath, keypairPath, constants.COPYFILE_EXCL);
    unlinkSync(generatedPath);
    rmdirSync(tempDir);
    return publicKey;
  } catch (error) {
    throw new Error(`Key generation stopped. Check ${tempDir}.`, { cause: error });
  }
}

console.log(generatePrmKeypair());