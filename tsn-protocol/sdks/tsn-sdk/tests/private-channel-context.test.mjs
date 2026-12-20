import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  deriveChannelAddresses, deriveChannelVerifierAddress, prepareChannelDeposit, readChannelContext,
} from "@trustlink/tsn-sdk/private-channel";
import { GPRU_PROGRAM_ID, GPRU_TCAP_PROGRAM_ID } from "../dist/tcap-gpru-credit.js";

const bytes = n => Buffer.alloc(32, n);
const publicKey = n => new PublicKey(bytes(n));
const blockhash = publicKey(6).toBase58();
const depositor = Keypair.fromSeed(bytes(7)).publicKey;
const params = { mint: publicKey(2), channelId: bytes(3), circuitCommitment: bytes(4), keyCommitment: bytes(5) };
const route = deriveChannelAddresses(params.mint, params.channelId);
const verifier = deriveChannelVerifierAddress(params.keyCommitment);
const assetRegistry = PublicKey.findProgramAddressSync([Buffer.from("tcap:asset-registry:v1")], GPRU_TCAP_PROGRAM_ID)[0];

function account(name, size, owner) {
  const data = Buffer.alloc(size);
  if (name) createHash("sha256").update(`account:${name}`).digest().copy(data, 0, 0, 8);
  return { owner, executable: false, lamports: 1, data };
}

function routeSnapshot() {
  const channel = account("TcapPrivateChannelV1", 218, GPRU_TCAP_PROGRAM_ID);
  channel.data[8] = 1;
  params.channelId.copy(channel.data, 10);
  route.assetEntry.toBuffer().copy(channel.data, 42);
  route.scope.copy(channel.data, 74);
  channel.data[137] = 9;
  channel.data.writeBigUInt64LE(2n, 138);
  channel.data.writeBigUInt64LE(500n, 146);
  params.circuitCommitment.copy(channel.data, 154);
  params.keyCommitment.copy(channel.data, 186);

  const funding = account("TcapFundingMerkleRootV1", 10306, GPRU_TCAP_PROGRAM_ID);
  funding.data.writeUInt16LE(3, 8);
  funding.data.writeUInt16LE(1, 10);
  funding.data[12] = PublicKey.findProgramAddressSync([Buffer.from("tcap:funding-root:v1"), route.assetEntry.toBuffer()], GPRU_TCAP_PROGRAM_ID)[1];
  funding.data[44] = 10;
  funding.data.writeBigUInt64LE(1n, 45);
  funding.data.writeUInt32LE(32, 53);
  funding.data.writeUInt32LE(128, 1081);
  funding.data[1085 + 31] = 10;
  funding.data.writeBigUInt64LE(1n, 1117);
  funding.data[1125 + 31] = 11;
  funding.data.writeUInt16LE(1, 10301);
  funding.data.writeUInt16LE(1, 10303);

  const asset = account("TcapAssetEntryV1", 287, GPRU_TCAP_PROGRAM_ID);
  assetRegistry.toBuffer().copy(asset.data, 12);
  asset.data.writeUInt32LE(11, 44);
  TOKEN_PROGRAM_ID.toBuffer().copy(asset.data, 48);
  params.mint.toBuffer().copy(asset.data, 80);
  asset.data[244] = 6;
  asset.data[245] = 1;
  asset.data[246] = 1;
  asset.data[283] = 1;
  asset.data[284] = 1;

  const key = account("GpruChannelVerifierV1", 1291, GPRU_PROGRAM_ID);
  key.data[8] = 1;
  key.data[10] = 1;
  params.circuitCommitment.copy(key.data, 11);
  params.keyCommitment.copy(key.data, 43);

  const vault = account(null, AccountLayout.span, TOKEN_PROGRAM_ID);
  params.mint.toBuffer().copy(vault.data, 0);
  route.channel.toBuffer().copy(vault.data, 32);
  vault.data.writeBigUInt64LE(500n, 64);
  vault.data[108] = 1;
  const mint = account(null, MintLayout.span, TOKEN_PROGRAM_ID);
  mint.data[44] = 6;
  mint.data[45] = 1;

  const config = account("TcapGlobalConfigV1", 244, GPRU_TCAP_PROGRAM_ID);
  assetRegistry.toBuffer().copy(config.data, 78);
  return [channel, funding, asset, key, vault, mint, config];
}

function connection(value = routeSnapshot(), blockhashSlot = 107) {
  return {
    blockhashReads: 0,
    async getMultipleAccountsInfoAndContext(addresses, config) {
      assert.deepEqual(addresses, [route.channel, route.fundingRoot, route.assetEntry, verifier, route.vault, route.mint, route.config]);
      assert.deepEqual(config, { commitment: "finalized" });
      return { context: { slot: 105 }, value };
    },
    async getLatestBlockhashAndContext(config) {
      this.blockhashReads++;
      assert.deepEqual(config, { commitment: "confirmed", minContextSlot: 105 });
      return { context: { slot: blockhashSlot }, value: { blockhash, lastValidBlockHeight: 400 } };
    },
  };
}

test("reads the pinned channel route and vault in one finalized snapshot", async () => {
  const context = await readChannelContext(connection(), params);
  assert.deepEqual(context, { route, verifier, slot: 105, asset: 11n, decimals: 6, root: 9n, nextSequence: 2n,
    backing: 500n, fundingRoot: 10n, fundingCount: 1n, depositsEnabled: true, withdrawalsEnabled: true });
});

test("rejects a missing route, wrong owner, unpinned verifier, truncated config and unbacked vault", async () => {
  for (const [change, expected] of [
    [snapshot => { snapshot[0] = null; }, /Missing or invalid channel account TcapPrivateChannelV1/],
    [snapshot => { snapshot[3].owner = GPRU_TCAP_PROGRAM_ID; }, /Missing or invalid channel account GpruChannelVerifierV1/],
    [snapshot => { snapshot[3].data[43] ^= 1; }, /enabled pinned circuit and key/],
    [snapshot => { snapshot[0].data[154] ^= 1; }, /enabled pinned circuit and key/],
    [snapshot => { snapshot[6].data = snapshot[6].data.subarray(0, 243); }, /Unsupported channel account layout/],
    [snapshot => { snapshot[1].data.writeUInt16LE(2, 8); }, /Invalid channel funding root layout/],
    [snapshot => { snapshot[1].data.writeUInt16LE(0, 10301); }, /Invalid channel funding root layout/],
    [snapshot => { snapshot[1].data.fill(0, 1125, 1157); }, /Channel funding history leaf/],
    [snapshot => { snapshot[1].data[10305] = 2; }, /Invalid channel funding root layout/],
    [snapshot => { snapshot[4].data.writeBigUInt64LE(499n, 64); }, /Invalid mint or reserve backing/],
  ]) {
    const snapshot = routeSnapshot();
    change(snapshot);
    await assert.rejects(readChannelContext(connection(snapshot), params), expected);
  }
});

test("prepares an unsigned deposit using the finalized mint decimals and exact note commitment", async () => {
  const rpc = connection();
  const prepared = await prepareChannelDeposit(rpc, { ...params, depositor, amount: "2.000005", fundingNoteCommitment: 12n });
  assert.equal(prepared.amountBaseUnits, 2_000_005n);
  assert.equal(prepared.blockhashContextSlot, 107);
  assert.equal(prepared.transaction.recentBlockhash, blockhash);
  assert.equal(prepared.transaction.lastValidBlockHeight, 400);
  assert.ok(prepared.transaction.feePayer.equals(depositor));
  assert.equal(prepared.transaction.signatures.length, 0);
  assert.equal(prepared.transaction.instructions.length, 1);
  const [deposit] = prepared.transaction.instructions;
  assert.ok(deposit.programId.equals(GPRU_TCAP_PROGRAM_ID));
  assert.ok(deposit.keys[5].pubkey.equals(getAssociatedTokenAddressSync(params.mint, depositor)));
  assert.ok(deposit.keys[6].pubkey.equals(route.vault));
  assert.equal(deposit.data.readBigUInt64LE(8), prepared.amountBaseUnits);
  assert.deepEqual(deposit.data.subarray(16), Buffer.from("0".repeat(62) + "0c", "hex"));
  assert.equal(rpc.blockhashReads, 1);
});

test("stops disabled or invalid deposits before requesting a blockhash", async () => {
  const snapshot = routeSnapshot();
  const input = { ...params, depositor, amount: "1", fundingNoteCommitment: 12n };
  snapshot[1].data.writeBigUInt64LE(1n << 32n, 45);
  snapshot[1].data.writeBigUInt64LE(1n << 32n, 1117);
  const full = connection(snapshot);
  await assert.rejects(prepareChannelDeposit(full, input), /Deposits are unavailable/);
  assert.equal(full.blockhashReads, 0);
  const rpc = connection();
  await assert.rejects(prepareChannelDeposit(rpc, { ...input, amount: "0.0000001" }), /at most 6 fractional digits/);
  await assert.rejects(prepareChannelDeposit(rpc, { ...input, fundingNoteCommitment: 0n }), /canonical BN254 scalar/);
  assert.equal(rpc.blockhashReads, 0);
});

test("rejects a blockhash read from before the finalized route snapshot", async () => {
  await assert.rejects(prepareChannelDeposit(connection(routeSnapshot(), 104), {
    ...params, depositor, amount: "1", fundingNoteCommitment: 12n,
  }), /blockhash predates the finalized route snapshot/);
});
