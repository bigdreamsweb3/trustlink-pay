import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { PublicKey, Transaction, buildVerifierInstructions, validateKeyArgs, buildRootActivation, decodeRoot, decodeFundingRoot, buildFundingRootInitialization, buildFundingRootMigration, decodeLegacyFundingRootForMigration, planFundingRootMigration, options, decodeVerifierVersion, assertLegacyVerifierAuthority, assertVerifierMatches, ADDRESSES, GPRU, TCAP } from "../hidden-head-setup.mjs";

const source = fs.readFileSync(new URL("../../tsn-protocol/programs/gpru/circuits/hidden_head_v1/main.circom", import.meta.url));
const digest = (...parts) => { const h = createHash("sha256"); for (const part of parts) h.update(part); return [...h.digest()]; };
function fixture() {
  const args = { public_input_count: 13, alpha_g1: Array(64).fill(1), beta_g2: Array(128).fill(2), gamma_g2: Array(128).fill(3), delta_g2: Array(128).fill(4), ic: Array.from({ length: 14 }, () => Array(64).fill(5)) };
  args.circuit_commitment = digest(Buffer.from("TSN_GPRU_HIDDEN_HEAD_CIRCUIT_V1\0"), source, Buffer.from("circomlib-poseidon-bn254-v1"));
  args.verifying_key_commitment = digest(Buffer.from("TSN_GPRU_GROTH16_VERIFYING_KEY_V1\0"), ...[args.alpha_g1, args.beta_g2, args.gamma_g2, args.delta_g2, ...args.ic].map(b => Buffer.from(b)));
  return args;
}
const authority = new PublicKey("11111111111111111111111111111112");

test("complete initialization is six packets within Solana's limit and the chunks reconstruct all fourteen points", () => {
  const material = validateKeyArgs(fixture(), source);
  const instructions = buildVerifierInstructions(authority, material);
  assert.equal(instructions.length, 6);
  for (const instruction of instructions) {
    const wire = new Transaction({ feePayer: authority, recentBlockhash: "11111111111111111111111111111111" }).add(instruction).serialize({ requireAllSignatures: false, verifySignatures: false });
    assert.ok(wire.length <= 1232);
  }
  assert.equal(instructions[0].data.length, 520);
  const reconstructed = [];
  for (const instruction of instructions.slice(1, -1)) {
    assert.equal(instruction.data[8], reconstructed.length / 64);
    assert.equal(instruction.data.length, 13 + instruction.data.readUInt32LE(9) * 64);
    reconstructed.push(...instruction.data.subarray(13));
  }
  assert.deepEqual(Buffer.from(reconstructed), Buffer.concat(material.points));
  assert.equal(instructions.at(-1).data.length, 8);
});

test("stale circuit, changed IC bytes and old eight-input keys are refused before any transaction", () => {
  const args = fixture();
  assert.throws(() => validateKeyArgs(args, Buffer.from("changed source")), /commitment/);
  args.ic[12][0] ^= 1;
  assert.throws(() => validateKeyArgs(args, source), /commitment/);
  args.public_input_count = 8;
  assert.throws(() => validateKeyArgs(args, source), /thirteen/);
});

test("root activation uses only the governance signer/config/root and rejects foreign or malformed root state", () => {
  const instruction = buildRootActivation(authority);
  assert.equal(instruction.keys.length, 3);
  assert.equal(instruction.keys[0].isSigner, true);
  assert.equal(instruction.keys[2].isWritable, true);
  const data = Buffer.alloc(124);
  Buffer.from(digest(Buffer.from("account:TcapCommitmentRootStateV1"))).subarray(0, 8).copy(data);
  data.writeUInt16LE(1, 8); data[122] = 1;
  assert.equal(decodeRoot({ owner: TCAP, data }).paused, true);
  assert.throws(() => decodeRoot({ owner: authority, data }), /invalid/);
  assert.throws(() => decodeRoot({ owner: TCAP, data: data.subarray(0, 123) }), /invalid/);
});

test("migration uses its explicit handler, remains six bounded packets and refuses foreign legacy authority",()=>{
  const material=validateKeyArgs(fixture(),source);
  const instructions=buildVerifierInstructions(authority,material,{migration:true});
  assert.deepEqual(instructions[0].data.subarray(0,8),Buffer.from(digest(Buffer.from("global:migrate_tin_credit_verifier_v1"))).subarray(0,8));
  assert.equal(instructions.length,6);
  for(const ix of instructions)assert.ok(new Transaction({feePayer:authority,recentBlockhash:"11111111111111111111111111111111"}).add(ix).serialize({requireAllSignatures:false,verifySignatures:false}).length<=1232);
  const data=Buffer.alloc(1388);Buffer.from(digest(Buffer.from("account:GpruHiddenHeadVerifierV1"))).subarray(0,8).copy(data);data.writeUInt16LE(1,8);authority.toBuffer().copy(data,10);
  const legacy={owner:GPRU,data};assert.equal(decodeVerifierVersion(legacy),1);assertLegacyVerifierAuthority(legacy,authority);
  assert.throws(()=>assertLegacyVerifierAuthority(legacy,TCAP),/Mother authority/);
  assert.throws(()=>assertVerifierMatches(legacy,material,authority),/invalid/);
});

test("funding initializer is governance-only and funding root decoder enforces shape, fields and capacity",()=>{
  const ix=buildFundingRootInitialization(authority);assert.equal(ix.keys.length,4);assert.ok(ix.keys[0].isSigner);assert.ok(ix.keys[0].isWritable);assert.equal(ix.keys[2].pubkey.toBase58(),ADDRESSES.fundingRoot.toBase58());
  const data=fundingFixture();
  assert.equal(decodeFundingRoot({owner:TCAP,data}).leafCount,"0");
  const wrongLength=Buffer.from(fundingFixture());wrongLength.writeUInt32LE(31,53);assert.throws(()=>decodeFundingRoot({owner:TCAP,data:wrongLength}),/Invalid/);
  assert.equal(decodeFundingRoot({owner:TCAP,data:fundingFixture(1n)}).leafCount,"1");
  assert.throws(()=>decodeFundingRoot({owner:GPRU,data}),/invalid/);
});

const fundingRootProgramId = TCAP.toBase58()
const fundingRootBump = PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1")],TCAP)[1]
const fundingRootDigest = createHash("sha256").update("account:TcapFundingMerkleRootV1").digest().subarray(0, 8)

function fundingFixture(leaves=0n,version=3,legacyTail=false) {
  if(version===1){return legacyFundingFixture(leaves)}
  const v2=version===2
  const data=Buffer.alloc(v2 ? 6209 : 10306)
  fundingRootDigest.copy(data)
  data.writeUInt16LE(version,8)
  data.writeUInt16LE(1,10)
  data[12]=fundingRootBump
  const total=Number(leaves)
  const count=Math.min(total,128)
  data[31]=1
  if(total===0)data[13]=1
  data.writeBigUInt64LE(leaves,45)
  data.writeUInt32LE(32,53)
  data.writeUInt32LE(128,1081)
  const entrySize=v2 ? 40 : 72
  const cursor=count===128 ? total%128 : count
  const start=count===128 ? cursor : 0
  for(let index=0;index<count;index++) {
    const slot=(start+index)%128
    const offset=1085+entrySize*slot
    data[offset+31]=index+1
    const entryCount=v2 ? BigInt(index+1) : BigInt(total-count+index+1)
    data.writeBigUInt64LE(entryCount,offset+32)
    if(!v2 && !legacyTail)data[offset+71]=index+2
  }
  if(count) {
    const latestSlot=(start+count-1)%128
    const latestOffset=1085+entrySize*latestSlot
    data.subarray(13,45).set(data.subarray(latestOffset,latestOffset+32))
  }
  else if(v2)data[45]=0
  if(v2) {
    data.writeUInt16LE(count,6205) // next_history_index: the next free slot
    data.writeUInt16LE(count,6207) // history_count
  } else {
    data.writeUInt16LE(cursor,10301) // a full ring starts at its oldest slot
    data.writeUInt16LE(count,10303)
    data[10305]=Number(legacyTail)
  }
  return data
}

function legacyFundingFixture(leaves) {
  const data=Buffer.alloc(1081)
  fundingRootDigest.copy(data)
  data.writeUInt16LE(1,8)
  data.writeUInt16LE(1,10)
  data[12]=fundingRootBump
  data[13]=1
  data.writeBigUInt64LE(leaves,45)
  data.writeUInt32LE(32,53)
  return data
}

test("funding V3 validates wrapped history, inactive zeros and latest-root agreement",()=>{
  const data=fundingFixture(129n)
  assert.equal(data.length,10306)
  assert.equal(data.readUInt16LE(10301),1)
  assert.equal(data.readUInt16LE(10303),128)
  assert.equal(data[10305],0)
  assert.equal(decodeFundingRoot({owner:TCAP,data}).historyCount,128)
  for(const offset of [10301,10303]) {
    const changed=Buffer.from(data)
    changed[offset]^=1
    assert.throws(()=>decodeFundingRoot({owner:TCAP,data:changed}),/Invalid/)
  }
  const invalidTail=Buffer.from(data)
  invalidTail[10305]=2
  assert.throws(()=>decodeFundingRoot({owner:TCAP,data:invalidTail}),/tail marker/)
  for(const index of [0,2,16]) {
    const changed=Buffer.from(data)
    changed[1085+72*index+71]=0
    assert.throws(()=>decodeFundingRoot({owner:TCAP,data:changed}),/Invalid/)
  }
  for(const offset of [8,12,53,1081]) {
    const changed=Buffer.from(data)
    changed[offset]^=1
    assert.throws(()=>decodeFundingRoot({owner:TCAP,data:changed}),/Invalid/)
  }
  const partial=fundingFixture(1n)
  partial[1085+72+71]=1
  assert.throws(()=>decodeFundingRoot({owner:TCAP,data:partial}),/Invalid/)
  const noLeaves=fundingFixture()
  noLeaves.writeUInt16LE(1,10303)
  assert.throws(()=>decodeFundingRoot({owner:TCAP,data:noLeaves}),/Invalid/)
  const migratedV2=fundingFixture(1n,3,true)
  assert.equal(decodeFundingRoot({owner:TCAP,data:migratedV2}).legacyTail,true)
})

test("explicit funding migration plans one governance packet, rent topup and authoritative seed without runtime legacy fallback",()=>{
  const instruction=buildFundingRootMigration(authority);
  assert.deepEqual(instruction.data,Buffer.from(digest(Buffer.from("global:migrate_funding_root_history_v1"))).subarray(0,8));
  assert.deepEqual(instruction.keys,buildFundingRootInitialization(authority).keys);
  const packet=new Transaction({feePayer:authority,recentBlockhash:"11111111111111111111111111111111"}).add(instruction).serialize({requireAllSignatures:false,verifySignatures:false});
  assert.ok(packet.length<=1232);
  assert.deepEqual(options(["migrate-funding-root","--wallet","/governance.json"]),{command:"migrate-funding-root",send:false,wallet:"/governance.json"});
  assert.equal(options(["migrate-funding-root","--send"]).send,true);
  for(const count of [0n,17n]) {
    const dataV2=fundingFixture(count,2);
    assert.equal(dataV2.length,6209);
    assert.equal(dataV2.readUInt16LE(8),2);
    assert.equal(dataV2.readUInt16LE(6207),Number(count));
    const v2={owner:TCAP,data:dataV2,lamports:1000};
    const v2plan=planFundingRootMigration(v2,1500);
    assert.equal(v2plan.required,true);
    assert.equal(v2plan.version,2);
    assert.equal(v2plan.leafCount,String(count));
    assert.equal(v2plan.historyCount,Number(count));
    assert.equal(v2plan.reallocBytes,4097);
    assert.equal(v2plan.rentTopUp,"500");
    assert.throws(()=>decodeFundingRoot(v2),/invalid/);
    const info={owner:TCAP,data:fundingFixture(count,1),lamports:1000};
    assert.equal(info.data.readUInt16LE(8),1);
    assert.equal(info.data.length,1081);
    assert.equal(decodeLegacyFundingRootForMigration(info).leafCount,String(count));
    assert.throws(()=>decodeFundingRoot(info),/invalid/);
    const plan=planFundingRootMigration(info,1500);
    assert.equal(plan.reallocBytes,9225);
    assert.equal(plan.rentTopUp,"500");
    assert.equal(plan.seededHistoryCount,count===0n ? 0 : 1);
    assert.equal(planFundingRootMigration({...info,lamports:1000},500).rentTopUp,"0");
    assert.throws(()=>planFundingRootMigration({...info,owner:GPRU},1500),/invalid/);
    assert.throws(()=>planFundingRootMigration({...info,lamports:-1},1500),/rent/);
  }
  assert.equal(planFundingRootMigration({owner:TCAP,data:fundingFixture(17n),lamports:1000},1500).required,false);
  assert.throws(()=>planFundingRootMigration(null,1500),/missing/);
  assert.throws(()=>decodeLegacyFundingRootForMigration({owner:TCAP,data:fundingFixture(1n,2)}),/invalid/i);
});
