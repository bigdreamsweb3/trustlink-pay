import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { addPoint, mulPointEscalar, r as scalarField, subOrder } from "@zk-kit/baby-jubjub";
import { poseidon2, poseidon8, poseidon12 } from "poseidon-lite";
import { digestMemos, digestPublishedBatch } from "./receipts.mjs";

const { derivePublicKey, signMessage } = createRequire(import.meta.url)("@zk-kit/eddsa-poseidon");
export const TREE_DEPTH = 4;
const PUBLIC_FIELDS = ["scope", "asset", "previousRoot", "nextRoot", "firstSequence", "receiptDigest"];
export const TRANSFER_WITNESS_FIELDS = [
  "positions", "keys", "keyPreimages", "balancesBefore", "balancesAfter",
  "spendNonces", "beforeBlindings", "afterBlindings", "siblings",
  "amounts", "salts", "memoDigests", "signatures",
];

export function asciiScalar(text) {
  return BigInt("0x" + Buffer.from(text, "ascii").toString("hex"));
}

const domains = {
  leaf: asciiScalar("TSN_PC_BALANCE_LEAF_V1"),
  intent: asciiScalar("TSN_PC_TRANSFER_INTENT_V1"),
};

export function balanceTree(accounts, scope, asset) {
  const leaves = Array(1 << TREE_DEPTH).fill(0n);
  for (const account of accounts.values()) {
    leaves[Number(account.position)] = poseidon8([
      domains.leaf, scope, asset, ...account.key, account.balance, account.nonce, account.blinding,
    ]);
  }
  const layers = [leaves];
  for (let level = 0; level < TREE_DEPTH; level += 1) {
    const children = layers[level];
    const parents = [];
    for (let index = 0; index < children.length; index += 2) {
      parents.push(poseidon2([children[index], children[index + 1]]));
    }
    layers.push(parents);
  }
  return layers;
}

export function siblingPath(layers, position) {
  let index = Number(position);
  const path = [];
  for (let level = 0; level < TREE_DEPTH; level += 1) {
    path.push(layers[level][index ^ 1]);
    index >>= 1;
  }
  return path;
}

export function toDecimalStrings(value) {
  return JSON.parse(JSON.stringify(value, (_key, field) =>
    typeof field === "bigint" ? field.toString(10) : field));
}

export function syntheticAccount(label, position, balance, nonce, blinding) {
  // Every odd integer is its own inverse modulo 8.
  const inverseEight = (1n + (8n - subOrder % 8n) * subOrder) / 8n;
  const seed = createHash("sha256").update("TSN_PC_SYNTHETIC_TEST_KEY:" + label).digest();
  const key = derivePublicKey(seed);
  return {
    position, balance, nonce, blinding, seed, key,
    keyPreimage: mulPointEscalar(key, inverseEight),
  };
}

export function signIntent(owner, intent) {
  const signature = signMessage(owner.seed, intent);
  return [...signature.R8, signature.S];
}

export function buildTransferBatch({ scope, asset, firstSequence, starting, transfers }) {
  const accounts = new Map(starting.map(item => [item.position, item]));
  let tree = balanceTree(accounts, scope, asset);
  const input = { scope, asset, previousRoot: tree[TREE_DEPTH][0], firstSequence };
  for (const field of TRANSFER_WITNESS_FIELDS) input[field] = [];
  const records = [];
  const intents = [];

  for (const transfer of transfers) {
    const { amount, salt } = transfer;
    const sender = accounts.get(transfer.sender);
    const recipient = accounts.get(transfer.recipient);
    const senderPath = siblingPath(tree, sender.position);
    const senderAfter = {
      ...sender,
      balance: (scalarField + sender.balance - amount) % scalarField,
      nonce: sender.nonce + 1n,
      blinding: transfer.blindings[0],
    };
    accounts.set(sender.position, senderAfter);
    tree = balanceTree(accounts, scope, asset);
    const recipientPath = siblingPath(tree, recipient.position);
    const recipientAfter = {
      ...recipient,
      balance: recipient.balance + amount + (transfer.unbackedCredit ?? 0n),
      blinding: transfer.blindings[1],
    };
    accounts.set(recipient.position, recipientAfter);
    tree = balanceTree(accounts, scope, asset);

    const memos = transfer.memos.map(memo => Buffer.from(memo, "utf8"));
    const memo = digestMemos(memos);
    const intent = poseidon12([
      domains.intent, scope, asset, sender.position, recipient.position, ...recipient.key,
      amount, sender.nonce, ...memo, salt,
    ]);
    intents.push(intent);
    records.push({ intentCommitment: intent, memos });
    input.positions.push([sender.position, recipient.position]);
    input.keys.push([sender.key, recipient.key]);
    input.keyPreimages.push([sender.keyPreimage, recipient.keyPreimage]);
    input.balancesBefore.push([sender.balance, recipient.balance]);
    input.balancesAfter.push([senderAfter.balance, recipientAfter.balance]);
    input.spendNonces.push([sender.nonce, recipient.nonce]);
    input.beforeBlindings.push([sender.blinding, recipient.blinding]);
    input.afterBlindings.push([senderAfter.blinding, recipientAfter.blinding]);
    input.siblings.push([senderPath, recipientPath]);
    input.amounts.push(amount);
    input.salts.push(salt);
    input.memoDigests.push(memo);
    input.signatures.push(signIntent(sender, intent));
  }

  input.nextRoot = tree[TREE_DEPTH][0];
  const publication = { scope, asset, firstSequence, records };
  input.receiptDigest = digestPublishedBatch(publication);
  return { input, intents, publication, ending: [...accounts.values()] };
}

export function buildFixtures() {
  const labScope = asciiScalar("TSN_PC_SYNTHETIC_LAB_V1");
  const firstSequence = 24n;
  const alice = syntheticAccount("Alice", 1n, 100n, 3n, 1001n);
  const bob = syntheticAccount("Bob", 6n, 0n, 7n, 1002n);
  const carol = syntheticAccount("Carol", 11n, 5n, 0n, 1003n);
  const fundedAccounts = [alice, bob, carol];
  // Bob starts at zero and can authorize the second transfer after the first one credits him.
  const payments = [
    {
      sender: alice.position, recipient: bob.position, amount: 30n, salt: 7001n,
      blindings: [2001n, 2002n], memos: ["synthetic Alice debit", "synthetic Bob credit"],
    },
    {
      sender: bob.position, recipient: carol.position, amount: 18n, salt: 7002n,
      blindings: [2003n, 2004n], memos: ["synthetic Bob debit", "synthetic Carol credit"],
    },
  ];

  function batch({ scope = labScope, asset = 1n, starting = fundedAccounts, transfers = payments } = {}) {
    return buildTransferBatch({ scope, asset, firstSequence, starting, transfers });
  }

  const valid = batch();
  function keepFirstApproval(variant) {
    return { ...variant.input, signatures: [valid.input.signatures[0], variant.input.signatures[1]] };
  }

  const wrongSigner = structuredClone(valid.input);
  wrongSigner.signatures[0] = signIntent(carol, valid.intents[0]);

  const alteredMemo = batch({
    transfers: [{ ...payments[0], memos: ["synthetic Alice debit", "changed Bob credit"] }, payments[1]],
  });
  // Both branches have valid second-step balances and paths. Only the original first step is supplied.
  const otherBranch = batch({ starting: [{ ...alice, balance: alice.balance + 1n }, bob, carol] });
  const staleIntermediateState = {
    ...valid.input,
    siblings: [valid.input.siblings[0], otherBranch.input.siblings[1]],
    nextRoot: otherBranch.input.nextRoot,
  };

  const malformedKeyPreimage = structuredClone(valid.input);
  malformedKeyPreimage.keyPreimages[0][0] = bob.keyPreimage;

  // The recipient need not sign. Both spend approvals remain valid even
  // when the fixture supplies an invalid recipient key in its starting tree.
  const senderPaysBoth = [payments[0], { ...payments[1], sender: alice.position }];
  const identityKey = [0n, 1n];
  const mixedOrderKey = addPoint(bob.key, [0n, scalarField - 1n]);
  const invalid = {
    overspending: batch({ transfers: [{ ...payments[0], amount: alice.balance + 1n }, payments[1]] }).input,
    inflation: batch({ transfers: [{ ...payments[0], unbackedCredit: 1n }, payments[1]] }).input,
    "wrong-signer": wrongSigner,
    "reused-approval": keepFirstApproval(batch({ starting: [{ ...alice, nonce: alice.nonce + 1n }, bob, carol] })),
    "changed-recipient": keepFirstApproval(batch({ transfers: [
      { ...payments[0], recipient: carol.position },
      { ...payments[1], sender: carol.position, recipient: bob.position },
    ] })),
    "mutated-memo": keepFirstApproval(alteredMemo),
    "stale-intermediate-state": staleIntermediateState,
    "cross-asset-approval": keepFirstApproval(batch({ asset: valid.input.asset + 1n })),
    "cross-scope-approval": keepFirstApproval(batch({ scope: labScope + 1n })),
    "malformed-key-preimage": malformedKeyPreimage,
    "identity-recipient": batch({
      starting: [alice, { ...bob, key: identityKey, keyPreimage: identityKey }, carol],
      transfers: senderPaysBoth,
    }).input,
    "non-subgroup-recipient": batch({
      starting: [alice, { ...bob, key: mixedOrderKey }, carol],
      transfers: senderPaysBoth,
    }).input,
  };

  const publicValues = input => PUBLIC_FIELDS.map(field => input[field]);
  const publication = valid.publication;
  const [first, second] = publication.records;
  const alteredMemoDigest = digestPublishedBatch({
    ...publication, records: [{ ...first, memos: alteredMemo.publication.records[0].memos }, second],
  });
  const reorderedDigest = digestPublishedBatch({ ...publication, records: [second, first] });
  return toDecimalStrings({
    input: valid.input,
    expectedPublic: publicValues(valid.input),
    invalid,
    alteredMemoPublic: publicValues({ ...valid.input, receiptDigest: alteredMemoDigest }),
    reorderedPublic: publicValues({ ...valid.input, receiptDigest: reorderedDigest }),
  });
}
