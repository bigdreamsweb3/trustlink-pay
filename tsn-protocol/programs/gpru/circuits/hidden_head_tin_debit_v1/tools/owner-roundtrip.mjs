// Sender recovery -> signed spending -> atomic transfer to offline recipient.
// Private values cross bounded subprocess pipes and are never written to reports.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const circuit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.resolve(circuit, "../../../../..");
const sdk = path.join(workspace, "tsn-protocol/sdks/tsn-sdk");
const require = createRequire(path.join(sdk, "package.json"));
const nacl = require("tweetnacl");
const { PublicKey } = require("@solana/web3.js");
const snarkjs = require(path.resolve(circuit, "../hidden_head_v1/node_modules/snarkjs"));
const python = process.env.GPRU_TIN_DEBIT_PYTHON ?? (process.platform === "win32" ? path.join(workspace, ".venv/Scripts/python.exe") : "python3");
const native = process.env.GPRU_NATIVE_LIBRARY_PATH ?? path.resolve(circuit, "../../target/node-native-funded-note/release", process.platform === "win32" ? "tsn_gpru_proof_contract.dll" : "libtsn_gpru_proof_contract.so");
const env = { ...process.env, GPRU_NATIVE_LIBRARY_PATH: native, PYTHONDONTWRITEBYTECODE: "1" };
let phase = "prerequisites";
const equal = (actual, expected) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(); };
const hex = value => BigInt(value).toString(16).padStart(64, "0");

function bridge(request, reject = false) {
  const result = spawnSync(python, [path.join(circuit, "offline/owner_bridge.py")], {
    cwd: circuit, env, input: JSON.stringify(request), encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  if (result.error) throw new Error();
  if (reject) {
    if (result.status === 0 || result.stdout !== "" || result.stderr.trim() !== "GPRU_OFFLINE_OWNER_BRIDGE_FAILED") throw new Error();
    return;
  }
  if (result.status !== 0 || result.stderr !== "") throw new Error();
  return JSON.parse(result.stdout);
}

function rejection(run) {
  let failed = false;
  try { run(); } catch { failed = true; }
  if (!failed) throw new Error();
}

try {
  for (const file of [native, path.join(sdk, "dist/gpru/tin-debit-record.js"), path.join(circuit, "build/native-tin-debit/dev/metadata.json")]) {
    if (!existsSync(file)) throw new Error();
  }
  const gpru = await import(pathToFileURL(path.join(sdk, "dist/gpru.js")));
  const opening = await import(pathToFileURL(path.join(sdk, "dist/gpru/tin-debit-opening.js")));
  const transfer = await import(pathToFileURL(path.join(sdk, "dist/gpru/tin-debit-record.js")));
  const history = await import(pathToFileURL(path.join(sdk, "dist/gpru/balance-history.js")));
  const credit = await import(pathToFileURL(path.join(sdk, "dist/gpru/transaction-record.js")));
  const scanKeys = await import(pathToFileURL(path.join(sdk, "dist/gpru/babyjub-delta-cipher.js")));
  const seeds = [new Uint8Array(32).fill(11), new Uint8Array(32).fill(22)];
  const ownerKeys = [nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(33)), nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(44))];
  const owners = ownerKeys.map(key => Buffer.from(key.publicKey).toString("hex"));
  let recipientWalletRequests = 0;
  const wallets = [{ publicKey: new PublicKey(ownerKeys[0].publicKey),
    signMessage: async message => nacl.sign.detached(message, ownerKeys[0].secretKey) },
    { publicKey: new PublicKey(ownerKeys[1].publicKey), signMessage: async () => { recipientWalletRequests++; throw new Error(); } }];
  const keys = seeds.map(seed => {
    const publicKey = gpru.deriveGpruElgamalPublicKey(seed);
    const scan = scanKeys.deriveGpruBalanceScanKeyV1(seed);
    const result = { gpruElgamalPublicKey: Buffer.from(publicKey).toString("hex"),
      gpruElgamalKeyCommitment: Buffer.from(gpru.deriveGpruElgamalKeyCommitment(1, publicKey)).toString("hex"),
      gpruBalanceScanPublicKeyX: hex(scan.publicKey.x), gpruBalanceScanPublicKeyY: hex(scan.publicKey.y) };
    scan.secret = 0n;
    return result;
  });
  const decryptContext = leg => ({ masterSeed: seeds[leg],
    gpruElgamalPublicKey: Buffer.from(keys[leg].gpruElgamalPublicKey, "hex"),
    gpruBalanceScanPublicKeyX: Buffer.from(keys[leg].gpruBalanceScanPublicKeyX, "hex"),
    gpruBalanceScanPublicKeyY: Buffer.from(keys[leg].gpruBalanceScanPublicKeyY, "hex") });
  const cases = [
    ["existing-recipient", {}], ["first-recipient", { freshRecipient: true }],
    ["full-spend", { amount: "100" }],
    ["blinding-carry", { senderBlinding: String(opening.GPRU_TIN_DEBIT_SUBORDER_V1 - 2n), recipientBlinding: String(opening.GPRU_TIN_DEBIT_SUBORDER_V1 - 3n) }],
    ["zero-balance-identity", { amount: "100", senderBlinding: String(opening.GPRU_TIN_DEBIT_SUBORDER_V1 - 37n), blindingDeltas: ["37", "41"] }],
    ["accumulated-credit-balances", { senderBalance: String((1n << 64n) + 5n), recipientBalance: String((1n << 64n) + 7n) }],
  ];
  let recoveredOwners = 0, witnessChecks = 0, privateRecoveryRejections = 0, consentRejections = 0, proofRejections = 0;
  let realProof;
  for (const [label, options] of cases) {
    phase = `${label}-credit-history`;
    const fixture = bridge({ mode: "bootstrap", keys, senderOwner: owners[0], options });
    let recipientRecoveryAllowed = false;
    const recoverPrior = leg => {
      if (leg === 1 && !recipientRecoveryAllowed) throw new Error();
      const memos = fixture.initialMemos[leg];
      if (memos === null) return { tokenId: 1, balance: "0", blinding: "0", sequence: "0", previousMemoCommitment: "0".repeat(64) };
      const records = memos.map((memoPayload, index) => ({ memoPayload,
        record: credit.decryptGpruLedgerMemoV1({ memoPayload, ...decryptContext(leg) }), onChainAction: fixture.initialActions[leg][index] }));
      const recovered = history.recoverGpruBalanceHistoryV1(records, String(memos.length));
      const balance = recovered.balances.find(value => value.tokenId === 1);
      return { tokenId: 1, balance: balance.amountBaseUnits, blinding: balance.blindingScalar,
        sequence: recovered.latestSequence, previousMemoCommitment: recovered.actions.at(-1).memoCommitment };
    };
    const senderPrior = recoverPrior(0);
    const args = fixture.args;
    const bound = opening.deriveGpruTinDebitCommitmentsV1({ senderRouteKeyCommitment: keys[0].gpruElgamalKeyCommitment,
      recipientRouteKeyCommitment: keys[1].gpruElgamalKeyCommitment, tokenId: Number(args.token_id),
      amountBaseUnits: args.amount, nonce: args.nonce, amountBlinding: args.amount_blinding,
      deploymentCommitment: hex(args.deployment), validAfterSlot: args.valid_after_slot, expiresAtSlot: args.expires_at_slot });
    const approvalMessage = opening.buildTinDebitApprovalMessageV1(bound.authorizationCommitment);
    args.approval = { ownerPublicKey: owners[0], signature: Buffer.from(nacl.sign.detached(approvalMessage, ownerKeys[0].secretKey)).toString("hex") };
    approvalMessage.fill(0);
    const senderOpening = await opening.signTinDebitOpeningV1({ ...senderPrior,
      version: 1, recordType: "tsn-gpru-tin-debit-opening-v1", leg: 0, authorizationCommitment: bound.authorizationCommitment,
      routeKeyCommitment: keys[0].gpruElgamalKeyCommitment }, wallets[0]);
    phase = `${label}-consented-preparation`;
    const request = { mode: "prepare", args, senderOpening };
    const prepared = bridge(request);
    for (const field of ["oldBalances", "oldBlindings", "newBalances", "newBlindings", "blindingCarries"]) equal(prepared.witness[field][1], "0");
    for (const [name, index] of [["amountCommitment", 8], ["authorizationCommitment", 9], ["actionCommitment", 10], ["nullifier", 11]]) equal(hex(prepared.publicInputs[index]), bound[name]);
    phase = `${label}-r1cs`;
    const original = Object.fromEntries(["log", "error", "warn", "info", "debug"].map(name => [name, console[name]]));
    try {
      for (const name of Object.keys(original)) console[name] = () => {};
      const witness = { type: "mem" };
      await snarkjs.wtns.calculate(prepared.witness, path.join(circuit, "build/native-tin-debit/main_js/main.wasm"), witness);
      if (!await snarkjs.wtns.check(path.join(circuit, "build/native-tin-debit/main.r1cs"), witness)) throw new Error();
      witnessChecks++;
    } finally { for (const name of Object.keys(original)) console[name] = original[name]; }
    if (label === "existing-recipient") {
      phase = "pinned-groth16-proof";
      const proved = spawnSync(process.execPath, [path.join(circuit, "tools/prove.mjs")], {
        cwd: circuit, env, input: JSON.stringify(prepared.witness), encoding: "utf8", maxBuffer: 1024 * 1024,
      });
      if (proved.error || proved.status !== 0 || proved.stderr !== "") throw new Error();
      realProof = JSON.parse(proved.stdout);
      equal(realProof.publicSignals, prepared.publicInputs);
      const vk = JSON.parse(readFileSync(path.join(circuit, "build/native-tin-debit/dev/verification_key.json"), "utf8"));
      if (!await snarkjs.groth16.verify(vk, realProof.publicSignals, realProof.proof)) throw new Error();
      for (const index of Array.from({length:26},(_,index)=>index)) {
        const changed = [...realProof.publicSignals];
        changed[index] = String((BigInt(changed[index]) + 1n) % opening.GPRU_TIN_DEBIT_FIELD_V1);
        if (await snarkjs.groth16.verify(vk, changed, realProof.proof)) throw new Error();
        proofRejections++;
      }
      phase = "opening-consent-rejections";
      const bad = structuredClone(request); bad.senderOpening.balance = "101";
      bridge(bad, true); consentRejections++;
      const stale = structuredClone(request); stale.senderOpening.sequence = "13";
      bridge(stale, true); consentRejections++;
      const swapped = structuredClone(request); swapped.senderOpening.leg = 1;
      bridge(swapped, true); consentRejections++;
    }
    phase = `${label}-owner-recovery`;
    recipientRecoveryAllowed = true;
    const prior = [senderPrior, recoverPrior(1)];
    for (const leg of [0, 1]) {
      const params = { ...decryptContext(leg), memoPayload: prepared.memos[leg], publicInputs: prepared.publicInputs.map(hex),
        expectedLeg: leg, priorOpening: prior[leg] };
      const recovered = transfer.recoverGpruTinDebitOwnerOpeningV1(params);
      const expected = leg === 0 ? prepared.expectedSenderOpening : { ...prepared.ownerHeads[1],
        balance: String(BigInt(prior[1].balance) + BigInt(args.amount)),
        blinding: String((BigInt(prior[1].blinding) + BigInt(prepared.witness.blindingDeltas[1])) % opening.GPRU_TIN_DEBIT_SUBORDER_V1) };
      equal(recovered, { tokenId: expected.tokenId, balance: expected.balance, blinding: expected.blinding,
        sequence: expected.sequence, previousMemoCommitment: expected.previousMemoCommitment });
      recoveredOwners++;
      for (const changed of [
        { ...params, masterSeed: seeds[1 - leg] }, { ...params, memoPayload: prepared.memos[1 - leg] },
        { ...params, priorOpening: { ...prior[leg], balance: String(BigInt(prior[leg].balance) + 1n) } },
        { ...params, priorOpening: { ...prior[leg], blinding: String((BigInt(prior[leg].blinding) + 1n) % opening.GPRU_TIN_DEBIT_SUBORDER_V1) } },
        { ...params, priorOpening: { ...prior[leg], previousMemoCommitment: hex(123) } },
        { ...params, memoPayload: params.memoPayload.slice(0, -1) + (params.memoPayload.at(-1) === "A" ? "B" : "A") },
      ]) { rejection(() => transfer.recoverGpruTinDebitOwnerOpeningV1(changed)); privateRecoveryRejections++; }
    }
    console.log(`Owner round trip passed: ${label}`);
  }
  equal(recipientWalletRequests, 0);
  const summary = { scope: "sender-authorized synthetic transfer with no recipient interaction before proof", cases: cases.length,
    recipientWalletRequests, recipientOpeningSupplied: false,
    r1csWitnessesAccepted: witnessChecks, ownerSuccessorsRecovered: recoveredOwners, proofVerified: !!realProof,
    modifiedPublicStatementsRejected: proofRejections, signedOpeningMutationsRejected: consentRejections,
    ownerRecoveryMutationsRejected: privateRecoveryRejections,
    circuitSourceSha256: createHash("sha256").update(readFileSync(path.join(circuit, "main.circom"))).digest("hex") };
  writeFileSync(path.join(circuit, "build/native-tin-debit/owner-roundtrip-results.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
} catch {
  process.stderr.write(`GPRU_OFFLINE_OWNER_ROUNDTRIP_FAILED:${phase}\n`);
  process.exit(1);
}
