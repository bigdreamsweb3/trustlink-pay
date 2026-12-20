import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// Use the installed TSN SDK dependency tree; the root checkout may contain
// incomplete package placeholders and setup does not require a built SDK.
const sdkRequire = createRequire(new URL("../tsn-protocol/sdks/tsn-sdk/package.json", import.meta.url));
const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } = sdkRequire("@solana/web3.js");
export { PublicKey, Transaction };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const GPRU = new PublicKey("6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR");
export const TCAP = new PublicKey("tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF");
export const TSNP = new PublicKey("TSN31jddtsmUg4D5aEdhY31nwB1e53VJJg9X8NoRP8V");
const pda = (program, seed) => PublicKey.findProgramAddressSync([Buffer.from(seed)], program)[0];
export const ADDRESSES = {
  mother: pda(TSNP, "tsn_mother_escrow"), config: pda(TCAP, "tcap:global-config:v1"),
  root: pda(TCAP, "tcap:commitment-root:v1"), fundingRoot:pda(TCAP,"tcap:funding-root:v1"), verifier: pda(GPRU, "gpru:hidden-head-verifier:v1"),
};
const digest = (...parts) => { const hash = createHash("sha256"); for (const part of parts) hash.update(part); return hash.digest(); };
const discriminator = (name) => digest(Buffer.from(`global:${name}`)).subarray(0, 8);
const accountDiscriminator = (name) => digest(Buffer.from(`account:${name}`)).subarray(0, 8);
const asBytes = (value, size, label) => {
  if (!Array.isArray(value) || value.length !== size || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error(`Invalid ${label}: expected ${size} bytes`);
  return Buffer.from(value);
};

export function validateKeyArgs(args, circuitSource) {
  if (args.public_input_count !== 13 || !Array.isArray(args.ic) || args.ic.length !== 14) throw new Error("Expected the current thirteen-input/fourteen-IC-point key");
  const header = [asBytes(args.alpha_g1, 64, "alpha"), ...["beta_g2", "gamma_g2", "delta_g2"].map(k => asBytes(args[k], 128, k))];
  const points = args.ic.map((p, index) => asBytes(p, 64, `IC ${index}`));
  if (points.some(point => point.every(byte => byte === 0))) throw new Error("IC points must be nonzero");
  const circuit = digest(Buffer.from("TSN_GPRU_HIDDEN_HEAD_CIRCUIT_V1\0"), circuitSource, Buffer.from("circomlib-poseidon-bn254-v1"));
  const key = digest(Buffer.from("TSN_GPRU_GROTH16_VERIFYING_KEY_V1\0"), ...header, ...points);
  if (!circuit.equals(asBytes(args.circuit_commitment, 32, "circuit commitment")) || !key.equals(asBytes(args.verifying_key_commitment, 32, "key commitment"))) throw new Error("Exported key/circuit commitment does not match current source and key bytes");
  return { circuit, key, header, points };
}

export function buildVerifierInstructions(authority, material, { migration = false, rekey = false } = {}) {
  const keys = [
    { pubkey: authority, isSigner: true, isWritable: true },
    { pubkey: ADDRESSES.mother, isSigner: false, isWritable: false },
    { pubkey: ADDRESSES.verifier, isSigner: false, isWritable: true },
  ];
  const instructions = [new TransactionInstruction({ programId: GPRU, keys: rekey ? keys : [...keys, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: Buffer.concat([discriminator(rekey ? "rekey_tin_credit_verifier_v1" : migration ? "migrate_tin_credit_verifier_v1" : "initialize_tin_credit_verifier_v1"), material.circuit, material.key, ...material.header]) })];
  for (let start = 0; start < 14; start += 4) {
    const points = material.points.slice(start, start + 4);
    const count = Buffer.alloc(4); count.writeUInt32LE(points.length);
    instructions.push(new TransactionInstruction({ programId: GPRU, keys, data: Buffer.concat([discriminator("write_tin_credit_verifier_ic_v1"), Buffer.from([start]), count, ...points]) }));
  }
  instructions.push(new TransactionInstruction({ programId: GPRU, keys, data: discriminator("enable_tin_credit_verifier_v1") }));
  return instructions;
}

export function buildRootActivation(authority) {
  return new TransactionInstruction({ programId: TCAP, keys: [
    { pubkey: authority, isSigner: true, isWritable: false },
    { pubkey: ADDRESSES.config, isSigner: false, isWritable: false },
    { pubkey: ADDRESSES.root, isSigner: false, isWritable: true },
  ], data: discriminator("activate_commitment_root_v1") });
}

export function buildFundingRootInitialization(authority) {
  return new TransactionInstruction({programId:TCAP,keys:[
    {pubkey:authority,isSigner:true,isWritable:true},
    {pubkey:ADDRESSES.config,isSigner:false,isWritable:false},
    {pubkey:ADDRESSES.fundingRoot,isSigner:false,isWritable:true},
    {pubkey:SystemProgram.programId,isSigner:false,isWritable:false},
  ],data:discriminator("initialize_private_funding_root_v1")});
}

export function buildFundingRootMigration(authority) {
  const instruction=buildFundingRootInitialization(authority);
  instruction.data=discriminator("migrate_funding_root_history_v1");
  return instruction;
}

const BN254 = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const canonicalField = bytes => BigInt("0x"+bytes.toString("hex")) < BN254;
export const FUNDING_ROOT_V2_BYTES = 6209;
export const FUNDING_ROOT_BYTES = 10306;
const HISTORY_START = 1085;
const HISTORY_ENTRY_BYTES = 72;
const HISTORY_CURSOR = HISTORY_START + HISTORY_ENTRY_BYTES * 128;

export function decodeFundingRoot(info) {
  const data=decodeAccount(info,TCAP,"TcapFundingMerkleRootV1",FUNDING_ROOT_BYTES);
  const prefix=decodeFundingPrefix(data,3);
  const cursor=data.readUInt16LE(HISTORY_CURSOR),count=data.readUInt16LE(HISTORY_CURSOR+2),leaves=BigInt(prefix.leafCount);
  const legacyTail=data[HISTORY_CURSOR+4];
  if(data.readUInt32LE(1081)!==128 || count>128 || cursor>=128 || (count<128 && cursor!==count)
    || (leaves===0n ? count!==0 : count===0 || BigInt(count)>leaves)) throw new Error("Invalid funding history layout");
  if(legacyTail>1)throw new Error("Invalid funding tail marker");
  const start=count===128 ? cursor : 0;
  for(let index=0;index<count;index++) {
    const offset=HISTORY_START+HISTORY_ENTRY_BYTES*((start+index)%128),root=data.subarray(offset,offset+32),entryCount=data.readBigUInt64LE(offset+32);
    const leaf=data.subarray(offset+40,offset+72);
    // A migrated entry has no historical leaf; a new entry may not be zero.
    if(root.every(byte=>byte===0) || !canonicalField(root) || entryCount!==leaves-BigInt(count)+BigInt(index)+1n
      || (!legacyTail && leaf.every(byte=>byte===0)) || !canonicalField(leaf)
      || (index===count-1 && root.toString("hex")!==prefix.currentRoot)) throw new Error("Invalid funding history entry");
  }
  if(data.subarray(HISTORY_START+HISTORY_ENTRY_BYTES*count,HISTORY_CURSOR).some(byte=>byte!==0))throw new Error("Invalid inactive funding history entry");
  return {...prefix,historyCount:count,nextHistoryIndex:cursor,legacyTail:legacyTail===1};
}

function decodeFundingPrefix(data,version) {
  const count=data.readBigUInt64LE(45);
  const bump=PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1")],TCAP)[1];
  if(data.readUInt16LE(8)!==version || data.readUInt16LE(10)!==1 || data[12]!==bump
    || count > 2n**32n || data.readUInt32LE(53)!==32
    || !canonicalField(data.subarray(13,45)) || data.subarray(13,45).every(byte=>byte===0)) throw new Error("Invalid funding root layout or field");
  for(let offset=57;offset<1081;offset+=32) if(!canonicalField(data.subarray(offset,offset+32))) throw new Error("Invalid funding frontier field");
  return {version,currentRoot:data.subarray(13,45).toString("hex"),leafCount:count.toString()};
}

/** Legacy decoding is reserved for explicit one-time migration/status inspection. */
export function decodeLegacyFundingRootForMigration(info) {
  return decodeFundingPrefix(decodeAccount(info,TCAP,"TcapFundingMerkleRootV1",1081),1);
}

function decodeFundingRootV2ForMigration(info) {
  const data=decodeAccount(info,TCAP,"TcapFundingMerkleRootV1",FUNDING_ROOT_V2_BYTES);
  const prefix=decodeFundingPrefix(data,2);
  const count=data.readUInt16LE(6207),next=data.readUInt16LE(6205),leaves=BigInt(prefix.leafCount);
  if(data.readUInt32LE(1081)!==128 || count>128 || next>=128 || (count<128 && next!==count)
    || (leaves===0n ? count!==0 : count===0 || BigInt(count)>leaves)) throw new Error("Invalid funding history layout");
  const start=count===128 ? next : 0;
  for(let index=0;index<count;index++) {
    const offset=HISTORY_START+40*((start+index)%128),root=data.subarray(offset,offset+32),entryCount=data.readBigUInt64LE(32+offset);
    if(root.every(byte=>byte===0) || !canonicalField(root) || entryCount!==leaves-BigInt(count)+BigInt(index)+1n
      || (index===count-1 && root.toString("hex")!==prefix.currentRoot)) throw new Error("Invalid funding history entry");
  }
  if(data.subarray(HISTORY_START+40*count,6205).some(byte=>byte!==0))throw new Error("Invalid inactive funding history entry");
  return {...prefix,historyCount:count,nextHistoryIndex:next};
}

export function planFundingRootMigration(info,minimumBalance) {
  if(!info)throw new Error("Cannot migrate a missing funding root; initialize it explicitly");
  if(!Number.isSafeInteger(minimumBalance) || minimumBalance<0 || !Number.isSafeInteger(info.lamports) || info.lamports<0) throw new Error("Invalid migration rent metadata");
  const isV2=info.data?.length===FUNDING_ROOT_V2_BYTES;
  const isV1=info.data?.length===1081;
  if(!isV1 && !isV2) {
    const current=decodeFundingRoot(info);
    return {required:false,...current,rentTopUp:"0",reallocBytes:0};
  }
  const old=isV2 ? decodeFundingRootV2ForMigration(info) : decodeLegacyFundingRootForMigration(info);
  return {required:true,...old,targetBytes:FUNDING_ROOT_BYTES,reallocBytes:FUNDING_ROOT_BYTES-info.data.length,
    rentTopUp:String(Math.max(0,minimumBalance-info.lamports)),seededHistoryCount:old.leafCount==="0" ? 0 : 1};
}

export function decodeVerifierVersion(info) {
  if(!info) return null;
  if(info.data.length===1388){const data=decodeAccount(info,GPRU,"GpruHiddenHeadVerifierV1",1388);if(data.readUInt16LE(8)!==1)throw new Error("Invalid legacy verifier version");return 1;}
  const data=decodeAccount(info,GPRU,"GpruHiddenHeadVerifierV2",1452);
  if(data.readUInt16LE(8)!==2)throw new Error("Invalid funded verifier version");
  return 2;
}

export function assertLegacyVerifierAuthority(info,authority) {
  if(decodeVerifierVersion(info)!==1 || !info.data.subarray(10,42).equals(authority.toBuffer())) throw new Error("Migration requires the existing V1 verifier controlled by Mother authority");
}

export function decodeAccount(info, owner, name, size) {
  if (!info || !info.owner.equals(owner) || info.data.length !== size || !info.data.subarray(0, 8).equals(accountDiscriminator(name))) throw new Error(`Missing or invalid ${name} account`);
  return info.data;
}

export function decodeRoot(info) {
  const data = decodeAccount(info, TCAP, "TcapCommitmentRootStateV1", 124);
  if (data.readUInt16LE(8) !== 1) throw new Error("Unsupported TCAP root version");
  return { currentRoot: data.subarray(12, 44).toString("hex"), previousRoot: data.subarray(44, 76).toString("hex"), sequence: data.readBigUInt64LE(80).toString(), paused: data[122] !== 0 };
}

export function assertVerifierMatches(info, material, authority) {
  const data = decodeAccount(info, GPRU, "GpruHiddenHeadVerifierV2", 1452);
  if (data.readUInt16LE(8) !== 2 || !data.subarray(10, 42).equals(authority.toBuffer()) || !data.subarray(42, 74).equals(material.circuit) || !data.subarray(74, 106).equals(material.key) || !data.subarray(108, 556).equals(Buffer.concat(material.header))) throw new Error("Existing verifier authority/header/commitments differ; refusing to overwrite it");
  if (data[106] !== 0 && !data.subarray(556).equals(Buffer.concat(material.points))) throw new Error("Enabled verifier key differs from exported key");
  return data[106] !== 0;
}

export function options(argv) {
  const selected = { command: argv[0] ?? "status", send: false };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--send") selected.send = true;
    else if (["--rpc", "--wallet", "--args"].includes(argv[i]) && argv[i + 1]) selected[argv[i++].slice(2)] = argv[i];
    else throw new Error(`Unknown or missing option: ${argv[i]}`);
  }
  if (!["status", "init-verifier", "migrate-verifier", "rekey-verifier", "init-funding-root", "migrate-funding-root", "activate-root"].includes(selected.command)) throw new Error("Usage: hidden-head-setup.mjs status|init-verifier|migrate-verifier|rekey-verifier|init-funding-root|migrate-funding-root|activate-root [--rpc URL] [--wallet KEYPAIR] [--args FILE] [--send]");
  return selected;
}

export async function main(argv) {
  const selected = options(argv);
  const rpc = selected.rpc ?? process.env.ANCHOR_PROVIDER_URL ?? process.env.TCAP_RPC_URL ?? "https://api.devnet.solana.com";
  const connection = new Connection(rpc, "confirmed");
  try {
    if (await connection.getGenesisHash() !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("This setup command requires Solana Devnet");
    const read = await connection.getMultipleAccountsInfoAndContext(Object.values(ADDRESSES), "confirmed");
    const [motherInfo, configInfo, rootInfo, fundingInfo, verifierInfo] = read.value;
    if (!motherInfo || !motherInfo.owner.equals(TSNP) || motherInfo.data.length < 40 || !motherInfo.data.subarray(0, 8).equals(accountDiscriminator("MotherEscrow"))) throw new Error("Missing or invalid Mother Escrow");
    const mother = new PublicKey(motherInfo.data.subarray(8, 40));
    const config = decodeAccount(configInfo, TCAP, "TcapGlobalConfigV1", 276);
    const governance = new PublicKey(config.subarray(14, 46));
    if (!config.subarray(208, 240).equals(ADDRESSES.root.toBuffer())) throw new Error("TCAP config does not bind the canonical root");
    const root = decodeRoot(rootInfo);
    const verifierVersion=decodeVerifierVersion(verifierInfo);
    const migrationInspection=["status","migrate-funding-root"].includes(selected.command);
    let fundingRoot=null;
    if(fundingInfo && migrationInspection && [1081,FUNDING_ROOT_V2_BYTES].includes(fundingInfo.data.length)) {
      fundingRoot={...decodeFundingPrefix(fundingInfo.data,fundingInfo.data.length===1081 ? 1 : 2),migrationRequired:true};
    } else if(fundingInfo) fundingRoot=decodeFundingRoot(fundingInfo);
    const summary = { checkedAt: new Date().toISOString(), slot: read.context.slot, rpc: new URL(rpc).origin, motherAuthority: mother.toBase58(), governanceAuthority: governance.toBase58(), accounts: Object.fromEntries(Object.entries(ADDRESSES).map(([name, key]) => [name, key.toBase58()])), config: { version: config.readUInt16LE(8), paused: config[207] !== 0, proofVerifierProgram: new PublicKey(config.subarray(174, 206)).toBase58(), proofVerifierEnabled: config[206] !== 0 }, root, fundingRoot, verifier: { version:verifierVersion, exists: !!verifierInfo, bytes: verifierInfo?.data.length ?? 0, enabled: verifierInfo ? verifierInfo.data[106] === 1 : false } };
    console.log(JSON.stringify(summary, null, 2));
    if (selected.command === "status") return summary;
    let instructions;
    let requiredAuthority;
    let material;
    let fundingMigration;
    if (selected.command === "activate-root") {
      if (!root.paused) { console.log("Root is already active; no transaction needed."); return; }
      if (root.sequence !== "0") throw new Error("Refusing first-use activation of a root with existing transitions");
      requiredAuthority = governance;
      instructions = [buildRootActivation(governance)];
    } else if(selected.command === "migrate-funding-root") {
      const minimumBalance=await connection.getMinimumBalanceForRentExemption(FUNDING_ROOT_BYTES,"confirmed");
      fundingMigration=planFundingRootMigration(fundingInfo,minimumBalance);
      console.log(JSON.stringify({fundingRootMigration:fundingMigration}));
      if(!fundingMigration.required){console.log("Funding root already uses the validated history layout; no transaction needed.");return;}
      requiredAuthority=governance;
      instructions=[buildFundingRootMigration(governance)];
    } else if(selected.command === "init-funding-root") {
      if(fundingInfo) {console.log("Funding root already initialized; no transaction needed.");return;}
      requiredAuthority=governance;
      instructions=[buildFundingRootInitialization(governance)];
    } else {
      requiredAuthority = mother;
      const argsPath = path.resolve(selected.args ?? path.join(ROOT, "tsn-protocol/programs/gpru/circuits/hidden_head_v1/build/hidden_head_v1/dev/verifier-init-args.json"));
      material = validateKeyArgs(JSON.parse(fs.readFileSync(argsPath, "utf8")), fs.readFileSync(path.join(ROOT, "tsn-protocol/programs/gpru/circuits/hidden_head_v1/main.circom")));
      if(verifierVersion===1) {
        if(selected.command!=="migrate-verifier") throw new Error("Existing twelve-input verifier requires explicit migrate-verifier");
        assertLegacyVerifierAuthority(verifierInfo,mother);
      } else if(selected.command==="migrate-verifier" && !verifierInfo) throw new Error("Cannot migrate a missing verifier; initialize it explicitly");
      if(selected.command==="rekey-verifier" && verifierVersion!==2) throw new Error("Rekey requires an existing V2 verifier");
      if(selected.command!=="rekey-verifier" && verifierVersion===2 && assertVerifierMatches(verifierInfo,material,mother)) {console.log("Verifier is enabled with the exact exported key; no transaction needed.");return;}
      instructions=buildVerifierInstructions(mother,material,{migration:verifierVersion===1,rekey:selected.command==="rekey-verifier"});
      if(verifierVersion===2 && selected.command!=="rekey-verifier") instructions.shift(); // Resume only a matching disabled V2 setup.
    }
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const sizes = instructions.map(ix => new Transaction({ feePayer: requiredAuthority, recentBlockhash: blockhash }).add(ix).serialize({ requireAllSignatures: false, verifySignatures: false }).length);
    if (sizes.some(size => size > 1232)) throw new Error("Setup transaction exceeds Solana packet limit");
    console.log(JSON.stringify({ mode: selected.send ? "SEND" : "READ-ONLY PLAN", command: selected.command, authority: requiredAuthority.toBase58(), transactions: instructions.length, packetBytes: sizes }));
    if (!selected.send) { console.log("Plan only. Add --send with the matching authority keypair to execute."); return; }
    const configured = selected.wallet ?? process.env.GPRU_AUTHORITY_KEYPAIR ?? process.env.SOLANA_WALLET ?? path.join(os.homedir(), ".config/solana/id.json");
    const walletPath = configured.startsWith("~/") ? path.join(os.homedir(), configured.slice(2)) : configured;
    const signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))));
    if (!signer.publicKey.equals(requiredAuthority)) throw new Error(`Wrong authority keypair: expected ${requiredAuthority.toBase58()}, supplied ${signer.publicKey.toBase58()}`);
    for (let index = 0; index < instructions.length; index++) {
      const signature = await sendAndConfirmTransaction(connection, new Transaction().add(instructions[index]), [signer], { commitment: "confirmed" });
      console.log(JSON.stringify({ transaction: index + 1, signature }));
    }
    const finalInfo = await connection.getAccountInfo(selected.command === "activate-root" ? ADDRESSES.root : ["init-funding-root","migrate-funding-root"].includes(selected.command) ? ADDRESSES.fundingRoot : ADDRESSES.verifier, "confirmed");
    if (material) {
      if (!assertVerifierMatches(finalInfo, material, requiredAuthority)) throw new Error("Verifier still disabled after setup");
      console.log("CONFIRMED: GPRU verifier enabled with the exact circuit/key commitments and all fourteen IC points.");
    } else if(selected.command === "migrate-funding-root") {
      const finalRoot=decodeFundingRoot(finalInfo);
      if(!finalInfo.data.subarray(10,1081).equals(fundingInfo.data.subarray(10,1081))
        || finalRoot.historyCount!==fundingMigration.seededHistoryCount)throw new Error("Funding root migration changed existing state or history seed");
      console.log(JSON.stringify({result:"CONFIRMED: TCAP funding root migrated in place with preserved state",...finalRoot}));
    } else if(selected.command === "init-funding-root") {
      const finalRoot=decodeFundingRoot(finalInfo);
      if(finalRoot.leafCount!=="0")throw new Error("Funding root initialization count is invalid");
      console.log(JSON.stringify({result:"CONFIRMED: TCAP funding root initialized",...finalRoot}));
    } else {
      const finalRoot = decodeRoot(finalInfo);
      if (finalRoot.paused || finalRoot.sequence !== "0" || finalRoot.currentRoot !== finalRoot.previousRoot || /^0+$/.test(finalRoot.currentRoot)) throw new Error("Root activation result failed validation");
      console.log(JSON.stringify({ result: "CONFIRMED: TCAP root active", ...finalRoot }));
    }
  } catch (error) {
    throw new Error(String(error?.message ?? error).replaceAll(rpc, new URL(rpc).origin));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
