import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { r as scalarField } from "@zk-kit/baby-jubjub";
import { poseidon1, poseidon2, poseidon3, poseidon4, poseidon5, poseidon8, poseidon14 } from "poseidon-lite";
import {
  TREE_DEPTH, TRANSFER_WITNESS_FIELDS, asciiScalar, balanceTree, buildTransferBatch,
  siblingPath, signIntent, syntheticAccount, toDecimalStrings,
} from "./fixtures.mjs";
import { digestBurnMemo, digestPublishedBatch } from "./receipts.mjs";

const FUNDING_DEPTH = 32;
const SPENT_DEPTH = 16;
const PUBLIC_FIELDS = [
  "scope", "asset", "previousRoot", "nextRoot", "firstSequence", "receiptDigest",
  "fundingRoot", "fundingCount", "withdrawalAmount", "destinationHigh", "destinationLow",
  "withdrawalClaim", "memoHigh", "memoLow",
];
const domains = {
  state: asciiScalar("TSN_PC_CUSTODY_STATE_V1"),
  mintBinding: asciiScalar("TSN_PC_MINT_BINDING_V1"),
  fundingNote: asciiScalar("TSN_FUNDING_NOTE_V1"),
  fundedLeaf: asciiScalar("TSN_FUNDED_LEAF_V1"),
  fundingNullifier: asciiScalar("TSN_FUNDING_NULLIFIER_V1"),
  burnIntent: asciiScalar("TSN_PC_BURN_INTENT_V1"),
  withdrawalClaim: asciiScalar("TSN_PC_WITHDRAW_CLAIM_V1"),
};

function sparsePath(entries, depth, position) {
  let nodes = new Map(entries);
  let empty = 0n;
  let index = position;
  const siblings = [];

  for (let level = 0; level < depth; level += 1) {
    siblings.push(nodes.get(index ^ 1n) ?? empty);
    const parents = new Map();
    for (const child of nodes.keys()) {
      const parent = child >> 1n;
      if (parents.has(parent)) continue;
      const left = parent << 1n;
      parents.set(parent, poseidon2([nodes.get(left) ?? empty, nodes.get(left + 1n) ?? empty]));
    }
    nodes = parents;
    empty = poseidon2([empty, empty]);
    index >>= 1n;
  }

  return { root: nodes.get(0n) ?? empty, siblings };
}

function fundedLeaf(scope, asset, recipient, amount, recipientSalt, secret) {
  const blinding = poseidon8([
    domains.mintBinding, scope, asset, recipient.position, ...recipient.key, amount, recipientSalt,
  ]);
  const note = poseidon3([domains.fundingNote, secret, blinding]);
  return poseidon4([domains.fundedLeaf, note, asset, amount]);
}

function replaceAccount(accounts, updated) {
  return accounts.map(account => account.position === updated.position ? updated : account);
}

function syntheticDestination(label) {
  const digest = createHash("sha256").update("TSN_PC_SYNTHETIC_DESTINATION_V1\0", "ascii").update(label).digest();
  return [digest.subarray(0, 16), digest.subarray(16)].map(limb => BigInt("0x" + limb.toString("hex")));
}

export function buildCustodyFixtures() {
  const scope = asciiScalar("TSN_PC_SYNTHETIC_CUSTODY_V1");
  const fundedAsset = 1n;
  const alice = syntheticAccount("Custody Alice", 1n, 0n, 0n, 1001n);
  const bob = syntheticAccount("Custody Bob", 6n, 0n, 0n, 1002n);
  const carol = syntheticAccount("Custody Carol", 11n, 0n, 0n, 1003n);
  const enrolled = [alice, bob, carol];
  const transfers = [
    {
      sender: alice.position, recipient: bob.position, amount: 30n, salt: 7001n,
      blindings: [2001n, 2002n], memos: ["synthetic Alice debit", "synthetic Bob credit"],
    },
    {
      sender: bob.position, recipient: carol.position, amount: 18n, salt: 7002n,
      blindings: [2003n, 2004n], memos: ["synthetic Bob debit", "synthetic Carol credit"],
    },
  ];

  const fundedAmount = 100n;
  const fundingSecret = 5001n;
  const mintRecipientSalt = 5002n;
  const fundingIndex = 1n;
  const fundingCount = 2n;
  const fundingLeaves = [
    [0n, fundedLeaf(scope, fundedAsset, bob, 25n, 5102n, 5101n)],
    [fundingIndex, fundedLeaf(scope, fundedAsset, alice, fundedAmount, mintRecipientSalt, fundingSecret)],
  ];
  const funding = sparsePath(fundingLeaves, FUNDING_DEPTH, fundingIndex);
  const fundingNullifier = poseidon2([domains.fundingNullifier, fundingSecret]);
  const spentLeaf = poseidon1([fundingNullifier]);
  const spentPosition = spentLeaf & ((1n << BigInt(SPENT_DEPTH)) - 1n);
  const spent = sparsePath([[spentPosition, spentLeaf]], SPENT_DEPTH, spentPosition);
  const unspent = sparsePath([], SPENT_DEPTH, spentPosition);
  const destination = syntheticDestination("Carol's synthetic token account");
  const alternateDestination = syntheticDestination("a different synthetic token account");
  const memo = Buffer.from("synthetic Carol withdrawal recovery data", "utf8");
  const alteredMemo = Buffer.from("changed Carol withdrawal recovery data", "utf8");

  function batch({
    asset = fundedAsset, starting = enrolled, firstSequence = 24n,
    mintPosition = alice.position, mintAmount = fundedAmount,
    spentBefore = unspent, payments = transfers, withdrawalAmount = 11n,
    withdrawalDestination = destination, withdrawalMemo = memo,
  } = {}) {
    const [destinationHigh, destinationLow] = withdrawalDestination;
    const [memoHigh, memoLow] = digestBurnMemo(withdrawalMemo);
    const custodyRoot = (balanceRoot, spentRoot) => poseidon5([domains.state, scope, asset, balanceRoot, spentRoot]);
    const before = balanceTree(starting, scope, asset);
    const mintAccount = starting.find(account => account.position === mintPosition);
    const minted = {
      ...mintAccount, balance: mintAccount.balance + mintAmount, blinding: mintAccount.blinding + 9001n,
    };
    const transition = buildTransferBatch({
      scope, asset, firstSequence, starting: replaceAccount(starting, minted), transfers: payments,
    });
    const afterTransfers = balanceTree(transition.ending, scope, asset);
    const burnAccount = transition.ending.find(account => account.position === carol.position);
    const burned = {
      ...burnAccount, balance: (scalarField + burnAccount.balance - withdrawalAmount) % scalarField,
      nonce: burnAccount.nonce + 1n, blinding: burnAccount.blinding + 9002n,
    };
    const ending = replaceAccount(transition.ending, burned);
    const after = balanceTree(ending, scope, asset);

    const burnSequence = firstSequence + 2n;
    const burnSalt = 8001n;
    const burnIntent = poseidon14([
      domains.burnIntent, scope, asset, burnSequence, burnAccount.position, ...burnAccount.key,
      burnAccount.nonce, withdrawalAmount, destinationHigh, destinationLow, memoHigh, memoLow, burnSalt,
    ]);

    const input = {
      ...transition.input,
      previousRoot: custodyRoot(before[TREE_DEPTH][0], spentBefore.root),
      nextRoot: custodyRoot(after[TREE_DEPTH][0], spent.root),
      fundingRoot: funding.root,
      fundingCount,
      mintPosition,
      mintKey: mintAccount.key,
      mintKeyPreimage: mintAccount.keyPreimage,
      mintBalance: mintAccount.balance,
      mintNonce: mintAccount.nonce,
      mintBlindings: [mintAccount.blinding, minted.blinding],
      mintSiblings: siblingPath(before, mintPosition),
      mintAmount,
      mintRecipientSalt,
      fundingSecret,
      fundingIndex,
      fundingSiblings: funding.siblings,
      spentSiblings: spentBefore.siblings,
      withdrawalAmount,
      destinationHigh,
      destinationLow,
      withdrawalClaim: poseidon5([domains.withdrawalClaim, scope, asset, burnSequence, burnIntent]),
      memoHigh,
      memoLow,
      burnPosition: burnAccount.position,
      burnKey: burnAccount.key,
      burnKeyPreimage: burnAccount.keyPreimage,
      burnBalance: burnAccount.balance,
      burnNonce: burnAccount.nonce,
      burnBlindings: [burnAccount.blinding, burned.blinding],
      burnSiblings: siblingPath(afterTransfers, burnAccount.position),
      burnSalt,
      burnSignature: signIntent(burnAccount, burnIntent),
    };
    return { input, ending, burnIntent, publication: transition.publication };
  }

  const valid = batch();
  const balances = valid.ending.map(account => account.balance);
  assert.deepEqual(balances, [70n, 12n, 7n]);
  assert.equal(balances.reduce((sum, balance) => sum + balance, valid.input.withdrawalAmount), fundedAmount);

  const repeated = batch({
    starting: valid.ending, firstSequence: valid.input.firstSequence + 3n, spentBefore: spent,
  });
  assert.equal(repeated.input.previousRoot, valid.input.nextRoot);

  const otherBranch = batch({ payments: [{ ...transfers[0], amount: 31n }, transfers[1]] });
  const staleSecondTransfer = Object.fromEntries(TRANSFER_WITNESS_FIELDS.map(field => [
    field, [valid.input[field][0], otherBranch.input[field][1]],
  ]));
  const changedDestination = batch({ withdrawalDestination: alternateDestination }).input;
  const changedMemo = batch({ withdrawalMemo: alteredMemo }).input;
  const invalid = {
    "wrong-mint-amount": batch({ mintAmount: fundedAmount + 1n }).input,
    "wrong-mint-recipient": batch({
      mintPosition: bob.position,
      payments: [
        { ...transfers[0], sender: bob.position, recipient: alice.position },
        { ...transfers[1], sender: alice.position },
      ],
    }).input,
    "cross-asset-issuance": batch({ asset: fundedAsset + 1n }).input,
    "outside-authenticated-funding-prefix": { ...valid.input, fundingCount: fundingIndex },
    "wrong-funding-root": { ...valid.input, fundingRoot: funding.root + 1n },
    "double-mint": repeated.input,
    "stale-intermediate-root": {
      ...valid.input,
      ...staleSecondTransfer,
      burnSiblings: otherBranch.input.burnSiblings,
      nextRoot: otherBranch.input.nextRoot,
    },
    "wrong-burn-signer": { ...valid.input, burnSignature: signIntent(alice, valid.burnIntent) },
    "withdrawal-overdraw": batch({ withdrawalAmount: valid.input.burnBalance + 1n }).input,
    "changed-burn-destination": { ...changedDestination, burnSignature: valid.input.burnSignature },
    "changed-burn-memo": { ...changedMemo, burnSignature: valid.input.burnSignature },
  };

  const [firstReceipt, secondReceipt] = valid.publication.records;
  const reorderedDigest = digestPublishedBatch({ ...valid.publication, records: [secondReceipt, firstReceipt] });
  const publicValues = input => PUBLIC_FIELDS.map(field => input[field]);
  const changedPublic = {
    "custody-changed-funding-root": publicValues(invalid["wrong-funding-root"]),
    "custody-changed-funding-count": publicValues(invalid["outside-authenticated-funding-prefix"]),
    "custody-changed-withdrawal-amount": publicValues({ ...valid.input, withdrawalAmount: 12n }),
    "custody-changed-withdrawal-claim": publicValues({ ...valid.input, withdrawalClaim: valid.input.withdrawalClaim + 1n }),
    "custody-changed-withdrawal-destination": publicValues({
      ...valid.input, destinationHigh: changedDestination.destinationHigh, destinationLow: changedDestination.destinationLow,
    }),
    "custody-changed-withdrawal-memo": publicValues({ ...valid.input, memoHigh: changedMemo.memoHigh, memoLow: changedMemo.memoLow }),
    "custody-reordered-transfer-receipts": publicValues({ ...valid.input, receiptDigest: reorderedDigest }),
  };
  return toDecimalStrings({ input: valid.input, expectedPublic: publicValues(valid.input), invalid, changedPublic });
}
