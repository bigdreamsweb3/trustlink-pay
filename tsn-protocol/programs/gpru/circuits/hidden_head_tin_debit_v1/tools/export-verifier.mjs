// Export public proof/verifier bytes and an optional unsigned governance plan.
// No RPC, keypair, wallet signature or transaction submission is used.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "build/native-tin-debit"), dev = path.join(build, "dev");
const require = createRequire(path.resolve(root, "../../../..", "sdks/tsn-sdk/package.json"));
const { PublicKey, SystemProgram } = require("@solana/web3.js");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--authority")) throw new Error("Usage: export-verifier.mjs [--authority <public-key>]");
const modulus = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const limb = value => Buffer.from(BigInt(value).toString(16).padStart(64,"0"),"hex");
const proof = JSON.parse(readFileSync(path.join(build,"synthetic-proof.json"),"utf8"));
const publicInputs = JSON.parse(readFileSync(path.join(build,"synthetic-public.json"),"utf8")).map(value => limb(value).toString("hex"));
const native = { publicInputs,
  proofA: Buffer.concat([limb(proof.pi_a[0]),limb((modulus-BigInt(proof.pi_a[1]))%modulus)]).toString("hex"),
  proofB: Buffer.concat([limb(proof.pi_b[0][1]),limb(proof.pi_b[0][0]),limb(proof.pi_b[1][1]),limb(proof.pi_b[1][0])]).toString("hex"),
  proofC: Buffer.concat([limb(proof.pi_c[0]),limb(proof.pi_c[1])]).toString("hex") };
const metadataPath = path.join(dev,"metadata.json");
const env = { ...process.env, GPRU_TIN_DEBIT_CIRCUIT_BUILD_DIR:build, GPRU_TIN_DEBIT_CIRCUIT_WASM_PATH:path.join(build,"main_js/main.wasm"),
  GPRU_TIN_DEBIT_PROVING_KEY_PATH:path.join(dev,"tin_debit_dev_only.zkey"), GPRU_TIN_DEBIT_VERIFICATION_KEY_PATH:path.join(dev,"verification_key.json"),
  GPRU_TIN_DEBIT_PROVER_METADATA_PATH:metadataPath, GPRU_TIN_DEBIT_PROVER_METADATA_SHA256:createHash("sha256").update(readFileSync(metadataPath)).digest("hex") };
const checked = spawnSync(process.execPath,[path.join(root,"tools/node-prove.mjs"),"--verify"],{cwd:root,env,input:JSON.stringify(native),encoding:"utf8",maxBuffer:32768});
if (checked.error || checked.status !== 0) throw new Error("TIN_DEBIT_PUBLIC_EXPORT_VERIFICATION_FAILED");
const result=JSON.parse(checked.stdout), key=Buffer.from(result.verifierBytes,"hex");
const fixture=Buffer.concat([key,...result.publicInputs.map(value=>Buffer.from(value,"hex")),...['proofA','proofB','proofC'].map(name=>Buffer.from(result[name],"hex"))]);
if(fixture.length!==3264)throw new Error("TIN_DEBIT_NATIVE_FIXTURE_SIZE_INVALID");
const fixturePath=path.join(build,"native-proof-fixture.bin");
if(existsSync(fixturePath)){if(!readFileSync(fixturePath).equals(fixture))throw new Error("TIN_DEBIT_EXISTING_FIXTURE_MISMATCH");}
else writeFileSync(fixturePath,fixture,{flag:"wx"});
if(args.length){
  const authority=new PublicKey(args[1]);
  if(authority.toBase58()!==args[1])throw new Error("TIN_DEBIT_AUTHORITY_INVALID");
  const program=new PublicKey("6XsdcNRG7SkSceLduXmEvbrpCqgHfM6oj12Qx49o1hVR"),tsnp=new PublicKey("TSN31jddtsmUg4D5aEdhY31nwB1e53VJJg9X8NoRP8V");
  const mother=PublicKey.findProgramAddressSync([Buffer.from("tsn_mother_escrow")],tsnp)[0],verifier=PublicKey.findProgramAddressSync([Buffer.from("gpru:tin-debit-verifier:v1")],program)[0];
  const disc=name=>createHash("sha256").update("global:"+name).digest().subarray(0,8);
  const configure=[{pubkey:authority.toBase58(),isSigner:true,isWritable:false},{pubkey:mother.toBase58(),isSigner:false,isWritable:false},{pubkey:verifier.toBase58(),isSigner:false,isWritable:true}];
  const instructions=[{name:"initialize_tin_debit_verifier_v1",programId:program.toBase58(),accounts:[{...configure[0],isWritable:true},...configure.slice(1),{pubkey:SystemProgram.programId.toBase58(),isSigner:false,isWritable:false}],
    dataBase64:Buffer.concat([disc("initialize_tin_debit_verifier_v1"),Buffer.from(result.circuitCommitment,"hex"),Buffer.from(result.verifyingKeyCommitment,"hex"),key.subarray(0,448)]).toString("base64")}];
  for(let start=0;start<27;start+=4){const count=Math.min(4,27-start),vector=Buffer.alloc(5);vector[0]=start;vector.writeUInt32LE(count,1);
    instructions.push({name:"write_tin_debit_verifier_ic_v1",programId:program.toBase58(),accounts:configure,dataBase64:Buffer.concat([disc("write_tin_debit_verifier_ic_v1"),vector,key.subarray(448+start*64,448+(start+count)*64)]).toString("base64")});}
  instructions.push({name:"enable_tin_debit_verifier_v1",programId:program.toBase58(),accounts:configure,dataBase64:disc("enable_tin_debit_verifier_v1").toString("base64")});
  writeFileSync(path.join(build,"verifier-instructions.json"),JSON.stringify({scope:"Unsigned development enrollment plan; operator must verify deployment and on-chain Mother authority",circuitCommitment:result.circuitCommitment,verifyingKeyCommitment:result.verifyingKeyCommitment,instructions},null,2)+"\n",{flag:"wx"});
}
console.log("Verified public native-proof fixture exported"+(args.length?" with unsigned governance instruction plan.":"."));
