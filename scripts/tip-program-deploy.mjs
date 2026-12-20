import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDevnetSbfV3, defaultDeployBuffer, devnetWslEnv, ensureDeployBufferSigner,
  readDevnetSbfV3, resolveDevnetDeployCli, resolveDevnetToolchain, runAnchorDeploy,
} from "./lib/devnet-sbf.mjs";
import { runInWsl } from "./run-in-wsl.mjs";

if (process.env.TSN_NATIVE_SOLANA_TOOLS !== "1") runInWsl({ forwardEnv: devnetWslEnv });

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = join(root, "tsn-protocol/programs/tip");
const anchorPath = join(workspace, "Anchor.toml");
const anchor = readFileSync(anchorPath, "utf8");
const configuredRpc = process.env.ANCHOR_PROVIDER_URL || anchor.match(/^cluster\s*=\s*"([^"]+)"/m)?.[1];
const walletConfig = anchor.match(/^wallet\s*=\s*"([^"]+)"/m)?.[1];
const programId = anchor.match(/^tins_program\s*=\s*"([^"]+)"/m)?.[1];
if (!configuredRpc || !walletConfig || !programId) {
  throw new Error(`TIP deployment settings are incomplete in ${anchorPath}`);
}

const wallet = walletConfig.startsWith("~/")
  ? join(homedir(), walletConfig.slice(2))
  : isAbsolute(walletConfig)
    ? walletConfig
    : resolve(workspace, walletConfig);
const artifact = "target/deploy/tins_program.so";
const artifactPath = join(workspace, artifact);
const keypair = "target/deploy/tins_program-keypair.json";
if (process.argv[2] === "build") {
  const tools = resolveDevnetToolchain();
  console.log(`Build TIP for Devnet: ${tools.builder} --arch v3`);
  buildDevnetSbfV3(tools, {
    workspace, manifest: "Cargo.toml", artifact: artifactPath,
    keypair: join(workspace, keypair),
  });
  console.log(`artifact: ${artifactPath}`);
  process.exit(0);
}
const image = readDevnetSbfV3(artifactPath);
const { solana, solanaVersion } = resolveDevnetDeployCli();
const fallbackRpc = "https://api.devnet.solana.com";
const candidates = [...new Set([configuredRpc, fallbackRpc])];
const transport = (process.env.TRUSTLINK_DEPLOY_TRANSPORT ?? "rpc").toLowerCase();
if (!["rpc", "quic"].includes(transport)) {
  throw new Error("TRUSTLINK_DEPLOY_TRANSPORT must be rpc or quic.");
}
const signAttemptsInput = process.env.TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS ?? "20";
const maxSignAttempts = Number(signAttemptsInput);
if (!/^\d+$/.test(signAttemptsInput) || !Number.isSafeInteger(maxSignAttempts) || maxSignAttempts < 5) {
  throw new Error("TRUSTLINK_DEPLOY_MAX_SIGN_ATTEMPTS must be an integer >= 5.");
}
const actualProgramId = execFileSync(solana, ["address", "-k", keypair], {
  cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}).trim();
if (actualProgramId !== programId) throw new Error(`TIP keypair resolves to ${actualProgramId}, expected ${programId}.`);

function rpcLabel(rpc) {
  const url = new URL(rpc);
  return `${url.protocol}//${url.host}${url.pathname}`;
}

function errorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error?.cause?.code;
  return redact(code ? `${message} (${code})` : message);
}

async function checkRpc(rpc) {
  let response;
  try {
    response = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash", params: [] }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    throw new Error(`Request to ${rpcLabel(rpc)} failed: ${errorMessage(error)}`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`Genesis check for ${rpcLabel(rpc)} returned HTTP ${response.status}.`);
  }
  const body = await response.json();
  if (body.error) {
    throw new Error(`Genesis check for ${rpcLabel(rpc)} returned a JSON-RPC error.`);
  }
  if (body.result !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") {
    throw new Error(`${rpcLabel(rpc)} did not return the Solana Devnet genesis hash.`);
  }
}

let selectedRpc;
const rpcFailures = [];
for (const rpc of candidates) {
  try {
    await checkRpc(rpc);
    selectedRpc = rpc;
    break;
  } catch (error) {
    rpcFailures.push(`${rpcLabel(rpc)}: ${errorMessage(error)}`);
    if (rpc === configuredRpc) {
      console.log(`TIP configured RPC check failed (${errorMessage(error)}); checking public Devnet RPC.`);
    }
  }
}
if (!selectedRpc) {
  throw new Error(
    `Configured TIP RPC and public Devnet RPC are unavailable; no deployment was attempted.\n` +
    rpcFailures.map((failure) => `- ${failure}`).join("\n"),
  );
}

const safeRpc = selectedRpc.replace(/([?&](?:api-key|key|token)=)[^&\s]+/gi, "$1<redacted>");
console.log(`TIP program deploy RPC: ${safeRpc}`);
console.log(`TIP program: ${programId}`);
console.log(`TIP upload CLI: ${solanaVersion}`);
console.log(`TIP deploy transport: ${transport.toUpperCase()}; max signing rounds: ${maxSignAttempts}`);
const solanaArgs = [
  "--upgrade-authority", wallet,
  "--max-sign-attempts", String(maxSignAttempts),
  "--commitment", "confirmed",
  ...(transport === "rpc" ? ["--use-rpc"] : []),
  "--verbose",
];

function redact(text) {
  return text.replace(/([?&](?:api-key|key|token)=)[^&\s)]+/gi, "$1<redacted>");
}

const bufferSigner = defaultDeployBuffer("tins_program", image);
ensureDeployBufferSigner({ solana, workspace, signer: bufferSigner });
console.log(`TIP deploy buffer signer: ${bufferSigner}`);
try {
  await runAnchorDeploy({
    solana, workspace, program: "tins_program", keypair, rpc: selectedRpc, wallet, solanaArgs, image, bufferSigner,
  });
} catch (error) {
  console.error(`TIP deploy did not return success. Buffer signer retained at ${bufferSigner}.`);
  throw error;
}
try {
  rmSync(bufferSigner, { force: true });
} catch {
  console.warn(`Could not remove the TIP deploy buffer signer at ${bufferSigner}.`);
}
console.log(`TIP Anchor deploy completed successfully for ${programId}.`);
