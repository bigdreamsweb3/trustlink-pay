import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { r as scalarField } from "@zk-kit/baby-jubjub";
import { poseidon2, poseidon4, poseidon8 } from "poseidon-lite";
import { asciiScalar, signIntent, syntheticAccount, toDecimalStrings } from "./fixtures.mjs";
import {
  CHECKPOINT_ACTION, CHECKPOINT_PUBLIC_FIELDS, checkpointFundingLeaf, checkpointFundingNote, checkpointIntent,
  checkpointRoot, digestCheckpointMemos, digestCheckpointReceipts, splitCheckpointBytes,
} from "./checkpoint-receipts.mjs";

const { idle, mint, transfer, burn } = CHECKPOINT_ACTION;
const balanceDomain = asciiScalar("TSN_PC_BALANCE_LEAF_V1");
const witnessFields = [
  "actions", "amounts", "positions", "keys", "recipientKeyPreimages", "balances", "nonces", "blindings", "siblings",
  "recipientNew", "memoDigests", "salts", "signatures", "fundingSecrets", "fundingIndices", "fundingSiblings", "spentSiblings",
];

function treeGeometry(levels, bitsPerLevel, hash) {
  const width = 1n << bitsPerLevel;
  const children = Array.from({ length: Number(width) }, (_, offset) => BigInt(offset));
  const zeros = [0n];
  for (let level = 0; level < levels; level += 1) zeros.push(hash(children.map(() => zeros[level])));
  return { levels, bitsPerLevel, width, children, zeros, hash };
}

const privateMapGeometry = treeGeometry(16, 2n, poseidon4);
const fundingTreeGeometry = treeGeometry(32, 1n, poseidon2);

function sparseTree(leaves, { levels, bitsPerLevel, width, children, zeros, hash }) {
  const layers = [leaves];
  for (let level = 0; level < levels; level += 1) {
    const levelNodes = layers[level];
    const parents = new Map();
    for (const index of levelNodes.keys()) {
      const parent = index >> bitsPerLevel;
      if (parents.has(parent)) continue;
      const firstChild = parent << bitsPerLevel;
      parents.set(parent, hash(children.map(offset => levelNodes.get(firstChild + offset) ?? zeros[level])));
    }
    layers.push(parents);
  }
  return {
    root: layers[levels].get(0n) ?? zeros[levels],
    path(index) {
      return layers.slice(0, levels).map((layer, level) => {
        const node = index >> (bitsPerLevel * BigInt(level));
        const digit = node & (width - 1n);
        const firstChild = node - digit;
        return children.filter(offset => offset !== digit).map(offset => layer.get(firstChild + offset) ?? zeros[level]);
      });
    },
  };
}

const emptyPrivateMap = sparseTree(new Map(), privateMapGeometry);

function balanceTree(state) {
  const leaves = new Map();
  for (const [position, account] of state.accounts) {
    leaves.set(position, poseidon8([
      balanceDomain, state.scope, state.asset, ...account.key, account.balance, account.nonce, account.blinding,
    ]));
  }
  return sparseTree(leaves, privateMapGeometry);
}

function syntheticMemos(label) {
  return [0, 1].map(side => Buffer.concat([0, 1].map(part =>
    createHash("sha512").update(`TSN checkpoint fixture ${label} ${side} ${part}`).digest())));
}

function slot(action, label, fields = {}) {
  return {
    action, label, amount: 0n, memos: syntheticMemos(label), salt: asciiScalar(`fixture:${label}`), ...fields,
  };
}

function publicValues(input) {
  return CHECKPOINT_PUBLIC_FIELDS.map(field => input[field]);
}

function proofFixture(batch) {
  return { input: batch.input, expectedPublic: publicValues(batch.input) };
}

export function buildCheckpointFixtures() {
  const scope = asciiScalar("TSN_PC_FIXTURE_CHECKPOINT_V1");
  const asset = 1n;
  const alice = syntheticAccount("Checkpoint Alice", 0x1ab082n, 0n, 0n, 0n);
  const bob = syntheticAccount("Checkpoint Bob", 0x932b0381n, 0n, 0n, 0n);
  const dummy = syntheticAccount("Checkpoint unused leg", 0n, 0n, 0n, 0n);
  const genesis = { scope, asset, sequence: 0n, accounts: new Map(), spent: new Map() };
  const defaultDestination = createHash("sha256").update("synthetic channel withdrawal destination").digest();
  const alternateDestination = createHash("sha256").update("different channel withdrawal destination").digest();

  const firstDeposit = slot(mint, "first mint", { recipient: alice, amount: 100n, fundingSecret: 901n, fundingIndex: 0n });
  const secondDeposit = slot(mint, "second mint", { recipient: alice, amount: 7n, fundingSecret: 902n, fundingIndex: 1n });
  const payment = slot(transfer, "payment", { sender: alice, recipient: bob, amount: 30n });
  const withdrawal = slot(burn, "withdrawal", { sender: bob, amount: 11n });

  function fundingSnapshot(deposits) {
    const leaves = new Map();
    for (const deposit of deposits) {
      const note = checkpointFundingNote({ ...deposit, scope, asset, memoDigest: digestCheckpointMemos(deposit.memos) });
      leaves.set(deposit.fundingIndex, checkpointFundingLeaf(note, asset, deposit.amount));
    }
    return { ...sparseTree(leaves, fundingTreeGeometry), count: BigInt(leaves.size) };
  }

  const firstFunding = fundingSnapshot([firstDeposit]);
  const bothFunding = fundingSnapshot([firstDeposit, secondDeposit]);

  function batch(start, operations, funding = firstFunding, payout = defaultDestination) {
    const state = { ...start, sequence: start.sequence + 2n, accounts: new Map(start.accounts), spent: new Map(start.spent) };
    const initial = { balance: balanceTree(state).root, spent: sparseTree(state.spent, privateMapGeometry).root };
    const destination = operations.some(operation => operation.action === burn) ? splitCheckpointBytes(payout) : [0n, 0n];
    const input = {
      scope: state.scope, asset: state.asset, firstSequence: start.sequence,
      previousBalanceRoot: initial.balance, previousSpentRoot: initial.spent,
      previousRoot: checkpointRoot(state.scope, state.asset, initial.balance, initial.spent),
      fundingRoot: funding.root, fundingCount: funding.count, withdrawalAmount: 0n,
      destinationHigh: destination[0], destinationLow: destination[1],
    };
    const records = [];
    for (const name of witnessFields) input[name] = [];

    operations.forEach((planned, index) => {
      const operation = planned.action === idle ? slot(idle, `${planned.label} ${start.sequence} ${index}`) : planned;
      const { action, amount, salt, fundingIndex = 0n, fundingSecret = 0n } = operation;
      const sender = operation.sender ? state.accounts.get(operation.sender.position) : undefined;
      const priorRecipient = operation.recipient && state.accounts.get(operation.recipient.position);
      const recipient = priorRecipient ?? operation.recipient;
      const senderPath = sender ? balanceTree(state).path(sender.position) : emptyPrivateMap.path(0n);
      const senderBlinding = sender ? sender.blinding + salt : 0n;
      if (sender) state.accounts.set(sender.position, {
        ...sender, balance: (scalarField + sender.balance - amount) % scalarField,
        nonce: sender.nonce + 1n, blinding: senderBlinding,
      });
      const recipientPath = recipient ? balanceTree(state).path(recipient.position) : emptyPrivateMap.path(0n);
      const recipientBlinding = recipient ? recipient.blinding + salt + BigInt(index) + 1n : 0n;
      if (recipient) state.accounts.set(recipient.position, {
        ...recipient, balance: recipient.balance + amount, blinding: recipientBlinding,
      });

      const memoDigest = digestCheckpointMemos(operation.memos);
      const intentCommitment = checkpointIntent({
        scope: state.scope, asset: state.asset, action, sender, recipient, amount, memoDigest, salt,
        destination: action === burn ? destination : [0n, 0n],
      });
      const signature = sender ? signIntent(operation.signer ?? sender, intentCommitment) : [0n, 1n, 0n];
      records.push({ intentCommitment, memos: operation.memos });
      if (action === burn) input.withdrawalAmount += amount;

      const legs = [sender ?? dummy, recipient ?? dummy];
      input.actions.push(action);
      input.amounts.push(amount);
      input.positions.push(legs.map(leg => leg.position));
      input.keys.push(legs.map(leg => leg.key));
      input.recipientKeyPreimages.push(legs[1].keyPreimage);
      input.balances.push(legs.map(leg => leg.balance));
      input.nonces.push(legs.map(leg => leg.nonce));
      input.blindings.push([[legs[0].blinding, senderBlinding], [legs[1].blinding, recipientBlinding]]);
      input.siblings.push([senderPath, recipientPath]);
      input.recipientNew.push(recipient && !priorRecipient ? 1n : 0n);
      input.memoDigests.push(memoDigest);
      input.salts.push(salt);
      input.signatures.push(signature);
      input.fundingSecrets.push(fundingSecret);
      input.fundingIndices.push(fundingIndex);
      input.fundingSiblings.push(funding.path(fundingIndex).map(([sibling]) => sibling));
      input.spentSiblings.push(sparseTree(state.spent, privateMapGeometry).path(fundingIndex));
      if (action === mint) state.spent.set(fundingIndex, 1n);
    });

    input.nextRoot = checkpointRoot(state.scope, state.asset, balanceTree(state).root, sparseTree(state.spent, privateMapGeometry).root);
    const publication = { scope: state.scope, asset: state.asset, firstSequence: start.sequence, records };
    input.receiptDigest = digestCheckpointReceipts(publication);
    return { input, state, publication };
  }

  const empty = slot(idle, "padding one");
  const alternateEmpty = slot(idle, "padding two");
  const issued = batch(genesis, [firstDeposit, empty]);
  assert.equal(issued.input.previousRoot, checkpointRoot(scope, asset, emptyPrivateMap.root, emptyPrivateMap.root));
  const paid = batch(issued.state, [alternateEmpty, payment]);
  const withdrawn = batch(paid.state, [withdrawal, empty]);
  const issuedAgain = batch(withdrawn.state, [alternateEmpty, secondDeposit], bothFunding);
  const combined = batch(genesis, [firstDeposit, payment]);
  assert.equal(issued.input.nextRoot, paid.input.previousRoot);
  assert.equal(paid.input.nextRoot, withdrawn.input.previousRoot);
  assert.equal(withdrawn.input.nextRoot, issuedAgain.input.previousRoot);
  assert.equal(withdrawn.state.accounts.get(alice.position).balance, 70n);
  assert.equal(withdrawn.state.accounts.get(bob.position).balance, 19n);
  assert.equal(issuedAgain.state.accounts.get(alice.position).balance, 77n);
  assert.equal(combined.input.nextRoot, paid.input.nextRoot);

  // Populate a single parent with four different leaves at the top of the
  // u32 range. Each low digit then has three distinguishable siblings.
  const neighbors = Array.from({ length: 4 }, (_, digit) =>
    syntheticAccount(`Quad digit ${digit}`, 0xfffffffcn + BigInt(digit), 0n, 0n, 0n));
  const populate = neighbors.map((recipient, digit) =>
    slot(transfer, `populate ${digit}`, { sender: alice, recipient, amount: 5n + BigInt(digit) }));
  const startPopulation = batch(issued.state, populate.slice(0, 2));
  const completePopulation = batch(startPopulation.state, populate.slice(2));
  const fourDigits = batch(completePopulation.state, [
    slot(transfer, "digits zero and one", { sender: neighbors[0], recipient: neighbors[1], amount: 2n }),
    slot(transfer, "digits two and three", { sender: neighbors[2], recipient: neighbors[3], amount: 3n }),
  ]);
  assert.deepEqual(fourDigits.input.positions.flat(), neighbors.map(account => account.position));
  for (const leg of fourDigits.input.siblings.flat()) {
    assert.equal(new Set(leg[0]).size, 3);
    assert(leg[0].every(sibling => sibling !== 0n));
  }
  const wrongSiblingOrder = structuredClone(fourDigits.input);
  wrongSiblingOrder.siblings[0][0][0].reverse();

  const identityRecipient = { ...alice, key: [0n, 1n], keyPreimage: [0n, 1n] };
  const identityDeposit = { ...firstDeposit, recipient: identityRecipient };
  const invalidInsertedKey = batch(genesis, [identityDeposit, empty], fundingSnapshot([identityDeposit]));

  const staleApproval = batch(paid.state, [alternateEmpty, payment]).input;
  staleApproval.signatures[1] = paid.input.signatures[1];
  const maxU64 = (1n << 64n) - 1n;
  // Synthetic bound-value predecessors isolate the arithmetic checks.
  const maxNonce = new Map(paid.state.accounts);
  maxNonce.set(bob.position, { ...maxNonce.get(bob.position), nonce: maxU64 });
  const maxBalance = new Map(paid.state.accounts);
  maxBalance.set(alice.position, { ...maxBalance.get(alice.position), balance: maxU64 });
  const paymentToMaxBalance = { ...payment, sender: bob, recipient: alice };

  const replayed = batch(issued.state, [firstDeposit, empty]);
  assert.equal(replayed.input.previousRoot, issued.input.nextRoot);
  const changedBurnDestination = batch(paid.state, [withdrawal, empty], firstFunding, alternateDestination).input;
  const changedBurnMemo = batch(paid.state, [{ ...withdrawal, memos: syntheticMemos("altered burn") }, empty]).input;
  const [firstRecord, secondRecord] = withdrawn.publication.records;
  const mutatedRecords = [{ ...firstRecord, memos: syntheticMemos("changed staged Memo") }, secondRecord];
  const mutatedDigest = digestCheckpointReceipts({ ...withdrawn.publication, records: mutatedRecords });
  const reorderedDigest = digestCheckpointReceipts({ ...withdrawn.publication, records: [secondRecord, firstRecord] });

  return toDecimalStrings({
    valid: {
      "deposit-only": proofFixture(issued),
      "transfer-only": proofFixture(paid),
      "withdrawal-only": proofFixture(withdrawn),
      "second-deposit": proofFixture(issuedAgain),
      "mint-and-transfer": proofFixture(combined),
      "all-quad-digits-and-high-bits": proofFixture(fourDigits),
    },
    invalid: {
      "all-idle": batch(genesis, [empty, alternateEmpty]).input,
      "two-burns": batch(paid.state, [withdrawal, { ...withdrawal, amount: 9n }]).input,
      "deposit-repeat": replayed.input,
      "deposit-repeat-same-checkpoint": batch(genesis, [firstDeposit, firstDeposit]).input,
      "incorrect-funded-amount": batch(genesis, [{ ...firstDeposit, amount: 101n }, empty]).input,
      "incorrect-funded-recipient": batch(genesis, [{ ...firstDeposit, recipient: bob }, empty]).input,
      "altered-mint-memo": batch(genesis, [{ ...firstDeposit, memos: syntheticMemos("altered mint") }, empty]).input,
      "outside-funding-prefix": { ...issuedAgain.input, fundingCount: 1n },
      "funding-count-overflow": { ...issuedAgain.input, fundingCount: (1n << 32n) + 1n },
      "stale-predecessor": { ...withdrawn.input, previousRoot: issued.input.previousRoot },
      "bad-sequence": { ...issued.input, firstSequence: (1n << 64n) - 2n },
      "wrong-quad-sibling-order": wrongSiblingOrder,
      "invalid-inserted-key": invalidInsertedKey.input,
      "wrong-signer": batch(paid.state, [{ ...withdrawal, signer: alice }, empty]).input,
      "reused-approval-after-nonce": staleApproval,
      "spend-nonce-overflow": batch({ ...paid.state, accounts: maxNonce }, [withdrawal, empty]).input,
      "recipient-balance-overflow": batch({ ...paid.state, accounts: maxBalance }, [paymentToMaxBalance, empty]).input,
      "withdrawal-overdraw": batch(paid.state, [{ ...withdrawal, amount: 31n }, empty]).input,
      "changed-withdrawal-destination": { ...changedBurnDestination, signatures: withdrawn.input.signatures },
      "changed-withdrawal-memo": { ...changedBurnMemo, signatures: withdrawn.input.signatures },
      "payout-without-burn": { ...issued.input, withdrawalAmount: 1n },
    },
    changedPublic: {
      "changed-public-memo": publicValues({ ...withdrawn.input, receiptDigest: mutatedDigest }),
      "reordered-public-slots": publicValues({ ...withdrawn.input, receiptDigest: reorderedDigest }),
      "changed-public-destination": publicValues({ ...withdrawn.input,
        destinationHigh: changedBurnDestination.destinationHigh, destinationLow: changedBurnDestination.destinationLow }),
      "changed-public-payout": publicValues({ ...withdrawn.input, withdrawalAmount: 12n }),
    },
  });
}
