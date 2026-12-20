import { sha256 } from "@noble/hashes/sha2";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, unpackAccount, unpackMint } from "@solana/spl-token";
import { PublicKey, type AccountInfo, type Connection, Transaction } from "@solana/web3.js";
import { Buffer } from "buffer";

import { parseTokenAmountToBaseUnits } from "./canonical-message.js";
import { canonicalFundingFieldHex } from "./gpru/funding-note.js";
import {
  buildChannelDeposit,
  deriveChannelAddresses,
  deriveChannelVerifierAddress,
  type ChannelAddresses,
} from "./private-channel.js";
import { GPRU_PROGRAM_ID, GPRU_TCAP_PROGRAM_ID } from "./tcap-gpru-credit.js";
import { createTcapDepositPermit, type TcapDepositPermitTerms } from "./tcap-deposit-permit.js";

export * from "./private-channel.js";
export * from "./private-channel-funding-note.js";

const FUNDING_TREE_CAPACITY = 1n << 32n;
const FUNDING_ROOT_BYTES = 10306;
const FUNDING_HISTORY_START = 1085;
const FUNDING_HISTORY_ENTRY_BYTES = 72;
const FUNDING_HISTORY_CAPACITY = 128;
const FUNDING_HISTORY_CURSOR = FUNDING_HISTORY_START + FUNDING_HISTORY_ENTRY_BYTES * FUNDING_HISTORY_CAPACITY;

export type ChannelContextParams = {
  mint: PublicKey;
  channelId: Uint8Array;
  circuitCommitment: Uint8Array;
  keyCommitment: Uint8Array;
};

/** Public route state at one finalized Solana slot. */
export type ChannelContext = {
  route: ChannelAddresses;
  verifier: PublicKey;
  slot: number;
  asset: bigint;
  decimals: number;
  root: bigint;
  nextSequence: bigint;
  backing: bigint;
  fundingRoot: bigint;
  fundingCount: bigint;
  depositsEnabled: boolean;
  withdrawalsEnabled: boolean;
};

type ChannelReadConnection = Pick<Connection, "getMultipleAccountsInfoAndContext">;
type ChannelDepositConnection = ChannelReadConnection & Pick<Connection, "getLatestBlockhashAndContext">;

function accountData(
  account: AccountInfo<Uint8Array> | null,
  owner: PublicKey,
  name: string,
  minimumSize: number,
): Buffer {
  if (!account || account.executable || !account.owner.equals(owner)) {
    throw new Error("Missing or invalid channel account " + name);
  }
  const data = Buffer.from(account.data);
  const discriminator = Buffer.from(sha256(Buffer.from("account:" + name))).subarray(0, 8);
  if (data.length < minimumSize || !data.subarray(0, 8).equals(discriminator)) {
    throw new Error("Unsupported channel account layout " + name);
  }
  return data;
}

function nonzeroField(bytes: Buffer, label: string): bigint {
  return BigInt("0x" + canonicalFundingFieldHex(bytes.toString("hex"), label));
}

function validateChannelFundingRoot(data: Buffer, route: ChannelAddresses): { root: bigint; count: bigint } {
  const [, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("tcap:funding-root:v1"), route.assetEntry.toBuffer()], GPRU_TCAP_PROGRAM_ID,
  );
  const leafCount = data.readBigUInt64LE(45);
  const cursor = data.readUInt16LE(FUNDING_HISTORY_CURSOR);
  const historyCount = data.readUInt16LE(FUNDING_HISTORY_CURSOR + 2);
  const legacyTail = data[FUNDING_HISTORY_CURSOR + 4]!;
  const rootBytes = data.subarray(13, 45);
  const root = nonzeroField(rootBytes, "Channel funding root");

  if (data.length !== FUNDING_ROOT_BYTES || data.readUInt16LE(8) !== 3 || data.readUInt16LE(10) !== 1
      || data[12] !== bump || data.readUInt32LE(53) !== 32
      || data.readUInt32LE(FUNDING_HISTORY_START - 4) !== FUNDING_HISTORY_CAPACITY
      || leafCount > FUNDING_TREE_CAPACITY || historyCount > FUNDING_HISTORY_CAPACITY
      || BigInt(historyCount) > leafCount || cursor >= FUNDING_HISTORY_CAPACITY
      || (historyCount < FUNDING_HISTORY_CAPACITY && cursor !== historyCount)
      || (leafCount === 0n ? historyCount !== 0 || cursor !== 0 : historyCount === 0)
      || legacyTail > 1) {
    throw new Error("Invalid channel funding root layout");
  }
  for (let offset = 57; offset < 1081; offset += 32) {
    canonicalFundingFieldHex(data.subarray(offset, offset + 32).toString("hex"), "Channel funding frontier", true);
  }

  for (let index = 0; index < FUNDING_HISTORY_CAPACITY; index++) {
    const active = index < historyCount;
    const physicalIndex = historyCount === FUNDING_HISTORY_CAPACITY
      ? (cursor + index) % FUNDING_HISTORY_CAPACITY : index;
    const offset = FUNDING_HISTORY_START + physicalIndex * FUNDING_HISTORY_ENTRY_BYTES;
    const entryRoot = data.subarray(offset, offset + 32);
    const entryCount = data.readBigUInt64LE(offset + 32);
    const entryLeaf = data.subarray(offset + 40, offset + FUNDING_HISTORY_ENTRY_BYTES);
    if (!active) {
      if (entryRoot.some(byte => byte !== 0) || entryCount !== 0n || entryLeaf.some(byte => byte !== 0)) {
        throw new Error("Invalid channel funding root history");
      }
      continue;
    }
    nonzeroField(entryRoot, "Channel funding history root");
    const leaf = canonicalFundingFieldHex(entryLeaf.toString("hex"), "Channel funding history leaf", legacyTail === 1);
    const expectedCount = leafCount - BigInt(historyCount) + BigInt(index) + 1n;
    if (entryCount !== expectedCount || (!legacyTail && BigInt("0x" + leaf) === 0n)
        || (index === historyCount - 1 && !entryRoot.equals(rootBytes))) {
      throw new Error("Invalid channel funding root history");
    }
  }
  return { root, count: leafCount };
}

/** Read the canonical vault, funding tree and channel head with the caller's pinned verifier. */
export async function readChannelContext(
  connection: ChannelReadConnection,
  params: ChannelContextParams,
): Promise<ChannelContext> {
  const circuit = Buffer.from(params.circuitCommitment);
  const key = Buffer.from(params.keyCommitment);
  if (circuit.length !== 32 || circuit.every(byte => byte === 0)) {
    throw new Error("Circuit commitment must be a nonzero 32-byte value");
  }
  const route = deriveChannelAddresses(params.mint, params.channelId);
  const verifier = deriveChannelVerifierAddress(key);
  const { context, value } = await connection.getMultipleAccountsInfoAndContext(
    [route.channel, route.fundingRoot, route.assetEntry, verifier, route.vault, route.mint, route.config],
    { commitment: "finalized" },
  );
  const [channelAccount, fundingAccount, assetAccount, verifierAccount, vaultAccount, mintAccount, configAccount] = value;
  const channel = accountData(channelAccount ?? null, GPRU_TCAP_PROGRAM_ID, "TcapPrivateChannelV1", 218);
  const funding = accountData(fundingAccount ?? null, GPRU_TCAP_PROGRAM_ID, "TcapFundingMerkleRootV1", FUNDING_ROOT_BYTES);
  const assetEntry = accountData(assetAccount ?? null, GPRU_TCAP_PROGRAM_ID, "TcapAssetEntryV1", 287);
  const verifierData = accountData(verifierAccount ?? null, GPRU_PROGRAM_ID, "GpruChannelVerifierV1", 1291);
  const config = accountData(configAccount ?? null, GPRU_TCAP_PROGRAM_ID, "TcapGlobalConfigV1", 244);

  if (channel[8] !== 1 || !channel.subarray(10, 42).equals(route.instance)
      || !channel.subarray(42, 74).equals(route.assetEntry.toBuffer())
      || !channel.subarray(74, 106).equals(route.scope)) {
    throw new Error("Channel account does not match the selected route");
  }
  if (!channel.subarray(154, 186).equals(circuit) || !channel.subarray(186, 218).equals(key)
      || verifierData[8] !== 1 || verifierData[10] !== 1
      || !verifierData.subarray(11, 43).equals(circuit) || !verifierData.subarray(43, 75).equals(key)) {
    throw new Error("Channel verifier does not match the enabled pinned circuit and key");
  }
  const { root: fundingRoot, count: fundingCount } = validateChannelFundingRoot(funding, route);
  if (!assetEntry.subarray(12, 44).equals(config.subarray(78, 110))
      || !assetEntry.subarray(48, 80).equals(TOKEN_PROGRAM_ID.toBuffer())
      || !assetEntry.subarray(80, 112).equals(route.mint.toBuffer())) {
    throw new Error("Channel asset is outside the registered classic SPL route");
  }

  const asset = BigInt(assetEntry.readUInt32LE(44));
  const decimals = assetEntry[244]!;
  const mint = unpackMint(route.mint, mintAccount ?? null, TOKEN_PROGRAM_ID);
  const vault = unpackAccount(route.vault, vaultAccount ?? null, TOKEN_PROGRAM_ID);
  const backing = channel.readBigUInt64LE(146);
  if (asset === 0n || !mint.isInitialized || decimals > 18 || decimals !== mint.decimals
      || !vault.isInitialized || !vault.mint.equals(route.mint) || !vault.owner.equals(route.channel)
      || vault.amount < backing) {
    throw new Error("Invalid mint or reserve backing for the selected channel");
  }
  const available = config[207] === 0 && assetEntry[247] === 0 && !vault.isFrozen
    && assetEntry[283] === 1 && assetEntry[284] === 1 && assetEntry[285] === 0;
  return {
    route, verifier, slot: context.slot, asset, decimals, backing,
    root: nonzeroField(channel.subarray(106, 138), "Channel head"),
    nextSequence: channel.readBigUInt64LE(138),
    fundingRoot,
    fundingCount,
    depositsEnabled: available && assetEntry[245] === 1 && fundingCount < FUNDING_TREE_CAPACITY,
    withdrawalsEnabled: available && assetEntry[246] === 1,
  };
}

/** Bind a detached owner approval to one funded note on a finalized Private Channel route. */
export async function prepareChannelDepositPermit(
  connection: ChannelReadConnection,
  params: ChannelContextParams & {
    depositor: PublicKey;
    amount: string;
    fundingNoteCommitment: bigint;
    expiresAt: number;
    source?: PublicKey;
  },
) {
  const context = await readChannelContext(connection, params);
  if (!context.depositsEnabled) throw new Error("Deposits are unavailable for this channel");
  const route = context.route;
  const terms: TcapDepositPermitTerms = {
    route: "channel",
    owner: params.depositor,
    source: params.source ?? getAssociatedTokenAddressSync(route.mint, params.depositor, true),
    config: route.config,
    assetEntry: route.assetEntry,
    target: route.channel,
    vault: route.vault,
    mint: route.mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    fundingRoot: route.fundingRoot,
    amountBaseUnits: parseTokenAmountToBaseUnits(params.amount, context.decimals),
    fundingNoteCommitment: params.fundingNoteCommitment.toString(16).padStart(64, "0"),
    expiresAt: params.expiresAt,
  };
  return { context, terms, permit: createTcapDepositPermit(terms) };
}

/** Build the unsigned wallet transaction for an already authorized pilot funding note. */
export async function prepareChannelDeposit(
  connection: ChannelDepositConnection,
  params: ChannelContextParams & {
    depositor: PublicKey;
    amount: string;
    fundingNoteCommitment: bigint;
    source?: PublicKey;
  },
) {
  const context = await readChannelContext(connection, params);
  if (!context.depositsEnabled) throw new Error("Deposits are unavailable for this channel");
  const amountBaseUnits = parseTokenAmountToBaseUnits(params.amount, context.decimals);
  const deposit = buildChannelDeposit({
    route: context.route,
    depositor: params.depositor,
    amount: amountBaseUnits,
    noteCommitment: params.fundingNoteCommitment,
    source: params.source,
  });
  const { context: blockhashContext, value } = await connection.getLatestBlockhashAndContext({
    commitment: "confirmed",
    minContextSlot: context.slot,
  });
  if (blockhashContext.slot < context.slot) {
    throw new Error("Channel deposit blockhash predates the finalized route snapshot");
  }
  const transaction = new Transaction({
    feePayer: params.depositor,
    blockhash: value.blockhash,
    lastValidBlockHeight: value.lastValidBlockHeight,
  }).add(deposit);
  return { transaction, context, amountBaseUnits, blockhashContextSlot: blockhashContext.slot };
}
