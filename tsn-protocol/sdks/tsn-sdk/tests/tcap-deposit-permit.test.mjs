import assert from "node:assert/strict";
import test from "node:test";
import { decodeApproveCheckedInstruction, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  ComputeBudgetProgram, Ed25519Program, Keypair, Message, PublicKey, SYSVAR_CLOCK_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import {
  assertSignedTcapDepositAllowanceTransaction, buildTcapDepositAllowance, buildTcapDepositAllowanceTransaction,
  buildTcapDepositPermitInstructions, createTcapDepositPermit, encodeSignedTcapDepositPermit, findTcapDepositPermitRedemption,
  prepareTcapDepositPermitTransaction, readFinalizedTcapDepositPermitState, readSignedTcapDepositPermit,
} from "@trustlink/tsn-sdk/tcap-deposit-permit";

const key = byte => new PublicKey(Buffer.alloc(32, byte));
const sameKeys = (left, right) => left.map(k => k.toBase58()).join() === right.map(String).join();
const owner = Keypair.fromSeed(Buffer.alloc(32, 7));
const payer = Keypair.fromSeed(Buffer.alloc(32, 12));
const tcapProgram = new PublicKey("tCaP5R8LZFL1ridm3JCAtiqFzNnZCQYj3Hb7kw42YZF");
const delegate = new PublicKey("J7g86FzgMaym2Pf1dAv4Lf4mYLLAr3oPNN996esyLEqY");
// The retired receipt PDA address; it must never appear in a built transaction.
const receipt = new PublicKey("F9jF5WSpEphNEPAPBxgqjk22AVNxRRDYZo7674KeWq4N");
const terms = {
  route: "native",
  config: key(1),
  owner: owner.publicKey,
  source: key(3),
  assetEntry: key(4),
  mint: key(5),
  tokenProgram: TOKEN_PROGRAM_ID,
  target: key(7),
  vault: key(8),
  fundingRoot: key(9),
  amountBaseUnits: 0x0102030405060708n,
  fundingNoteCommitment: "0b".repeat(32),
  expiresAt: 2_000_000_000,
};

// The Rust permit hashes these exact fields and formats the result in base58.
const vectors = {
  native: {
    base58: "7Ei6dXdFX1g14q3TQ6TzFp77eMvjdPYJusRHS3pKWHTp",
    discriminator: "68f0e15453108f6c",
  },
  channel: {
    base58: "HbEdNh5KwwpbAJ7aCgKrVMC6oqbYztaBs5kRauqbKBgT",
    discriminator: "280a9877b810929f",
  },
};
const args = Buffer.from("0807060504030201" + terms.fundingNoteCommitment + "0094357700000000", "hex");
const messageFor = route => Buffer.from("TrustLink Devnet TCAP deposit permit v1\n" + vectors[route].base58);
const signMessage = message => nacl.sign.detached(message, owner.secretKey);

test("both permit routes match the canonical digest and the 12-account Rust wire", () => {
  for (const [route, vector] of Object.entries(vectors)) {
    const routeTerms = { ...terms, route };
    const message = messageFor(route);
    const permit = createTcapDepositPermit(routeTerms);
    assert(permit.tcapProgramId.equals(tcapProgram));
    assert(permit.delegate.equals(delegate));
    assert.deepEqual(permit.digest, new PublicKey(vector.base58).toBuffer());
    assert.deepEqual(permit.message, message);
    assert.deepEqual(permit.args, args);

    const ownerSignature = signMessage(message);
    const [verifySignature, deposit] = buildTcapDepositPermitInstructions(routeTerms, ownerSignature, payer.publicKey);
    assert(verifySignature.programId.equals(Ed25519Program.programId));
    assert.deepEqual(verifySignature.keys, []);
    const header = Buffer.from([1, 0, 48, 0, 255, 255, 16, 0, 255, 255, 112, 0, 0, 0, 255, 255]);
    header.writeUInt16LE(message.length, 12);
    assert.deepEqual(verifySignature.data, Buffer.concat([header, terms.owner.toBuffer(), ownerSignature, message]));
    assert(deposit.programId.equals(tcapProgram));
    assert.deepEqual(deposit.data, Buffer.concat([Buffer.from(vector.discriminator, "hex"), args]));
    // The Rust constraint test derives writable from declared mutability; assert the
    // program-critical keys and the total count instead of a hand-maintained list.
    assert.equal(deposit.keys.length, 12);
    assert(deposit.keys[0].pubkey.equals(payer.publicKey) && deposit.keys[0].isSigner && deposit.keys[0].isWritable);
    assert(deposit.keys[8].pubkey.equals(terms.fundingRoot) && deposit.keys[8].isWritable);
    assert(sameKeys([deposit.keys[9].pubkey], [delegate]) && !deposit.keys[9].isWritable);
    assert(deposit.keys.every(({ pubkey }) => !pubkey.equals(receipt)));
    assert.deepEqual(deposit.keys.slice(1, 8).map(({ pubkey }) => pubkey.toBase58()),
      [terms.config, terms.assetEntry, terms.target, terms.source, terms.vault, terms.mint, terms.tokenProgram].map(k => k.toBase58()));
  }
});

test("SPL ApproveChecked grants only the exact amount to the canonical source delegate", () => {
  for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const instruction = buildTcapDepositAllowance({ ...terms, tokenProgram }, 6);
    const { keys, data } = decodeApproveCheckedInstruction(instruction, tokenProgram);
    assert.equal(data.amount, terms.amountBaseUnits);
    assert.equal(data.decimals, 6);
    assert.deepEqual(keys, {
      account: { pubkey: terms.source, isWritable: true, isSigner: false },
      mint: { pubkey: terms.mint, isWritable: false, isSigner: false },
      delegate: { pubkey: delegate, isWritable: false, isSigner: false },
      owner: { pubkey: terms.owner, isWritable: false, isSigner: true },
      multiSigners: [],
    });
  }
  assert.throws(() => buildTcapDepositAllowance({
    ...terms, route: "channel", tokenProgram: TOKEN_2022_PROGRAM_ID,
  }, 6), /Unsupported token program/);
});

test("the owner must sign the textual digest for the exact deposit terms", () => {
  const signature = signMessage(messageFor("native"));
  const changes = {
    amountBaseUnits: terms.amountBaseUnits + 1n,
    vault: key(22),
    source: key(23),
    expiresAt: terms.expiresAt + 1,
    fundingNoteCommitment: "0c".repeat(32),
    route: "channel",
  };
  for (const [field, value] of Object.entries(changes)) {
    assert.throws(() => buildTcapDepositPermitInstructions({ ...terms, [field]: value }, signature, payer.publicKey),
      /Invalid owner signature/, field);
  }
  const rawDigest = new PublicKey(vectors.native.base58).toBuffer();
  assert.throws(() => buildTcapDepositPermitInstructions(terms, signMessage(rawDigest), payer.publicKey),
    /Invalid owner signature/);
});

test("expired or invalid permits fail before a blockhash request", async t => {
  t.mock.method(Date, "now", () => (terms.expiresAt + 1) * 1000);
  const connection = { getLatestBlockhashAndContext: () => assert.fail("unexpected blockhash request") };
  await assert.rejects(
    prepareTcapDepositPermitTransaction(connection, terms, signMessage(messageFor("native")), payer.publicKey),
    /permit expired/,
  );
  await assert.rejects(
    prepareTcapDepositPermitTransaction(connection, terms, new Uint8Array(64), payer.publicKey),
    /Invalid owner signature/,
  );
});

test("different payer signatures and blockhashes build the same exact 12-account permit", async t => {
  t.mock.method(Date, "now", () => (terms.expiresAt - 60) * 1000);
  const signature = signMessage(messageFor("native"));
  const attempts = [];
  for (const [byte, signer] of [[31, payer], [32, Keypair.fromSeed(Buffer.alloc(32, 13))]]) {
    const blockhash = key(byte).toBase58();
    const context = { blockhash, lastValidBlockHeight: 400 + byte, contextSlot: 500 + byte };
    const connection = {
      async getLatestBlockhashAndContext(commitment) {
        assert.equal(commitment, "confirmed");
        return { context: { slot: context.contextSlot }, value: { blockhash, lastValidBlockHeight: context.lastValidBlockHeight } };
      },
    };
    const prepared = await prepareTcapDepositPermitTransaction(connection, terms, signature, signer.publicKey);
    assert.deepEqual(prepared.blockhashContext, context);
    assert.equal(prepared.transaction.lastValidBlockHeight, context.lastValidBlockHeight);
    prepared.transaction.sign(signer);
    const tx = Transaction.from(prepared.transaction.serialize());
    assert.equal(tx.recentBlockhash, blockhash);
    assert(tx.verifySignatures());
    assert.equal(tx.signatures.length, 1);
    assert(tx.signatures[0].publicKey.equals(signer.publicKey));
    assert.equal(tx.instructions[1].keys.length, 12);
    assert(tx.instructions[1].keys[8].pubkey.equals(terms.fundingRoot));
    assert(tx.instructions[1].keys.every(({ pubkey }) => !pubkey.equals(receipt)));
    attempts.push(tx);
  }
  assert.notDeepEqual(attempts[0].signature, attempts[1].signature);
  assert.deepEqual(attempts[0].instructions[0].data, attempts[1].instructions[0].data);
  assert.deepEqual(attempts[0].instructions[1].data, attempts[1].instructions[1].data);
});

test("expired permits are detected from one finalized clock bank", async () => {
  const data = Buffer.alloc(40);
  data.writeBigUInt64LE(108n);
  data.writeBigInt64LE(BigInt(terms.expiresAt), 32);
  const connection = { async getAccountInfoAndContext(keyToRead, commitment) {
    assert(keyToRead.equals(SYSVAR_CLOCK_PUBKEY)); assert.equal(commitment, "finalized");
    return { context: { slot: 108 }, value: { data } };
  } };
  assert.deepEqual(await readFinalizedTcapDepositPermitState(connection, terms), { slot: 108, expired: true });
  assert.equal((await readFinalizedTcapDepositPermitState(connection, { ...terms, expiresAt: terms.expiresAt + 1 })).expired, false);
});
test("a signed permit round-trips canonical JSON and fixes the allowance to its note", () => {
  const signature = signMessage(messageFor("native"));
  const payload = encodeSignedTcapDepositPermit(terms, signature);
  assert.equal(payload.terms.amountBaseUnits, terms.amountBaseUnits.toString());
  assert.deepEqual(readSignedTcapDepositPermit(payload).ownerSignature, Buffer.from(signature));
  assert.throws(() => readSignedTcapDepositPermit({ ...payload, terms: { ...payload.terms, target: key(13).toBase58() } }), /Invalid owner signature/);
  assert.throws(() => readSignedTcapDepositPermit({ ...payload, terms: { ...payload.terms, tcapProgramId: key(13).toBase58() } }), /Invalid signed/);
  assert(!createTcapDepositPermit({ ...terms, fundingNoteCommitment: "0c".repeat(32) }).delegate.equals(delegate));
});

const allowanceContext = { blockhash: key(31).toBase58(), lastValidBlockHeight: 500, contextSlot: 100 };
const buildAllowance = (permitTerms = terms) => buildTcapDepositAllowanceTransaction(permitTerms, 6, allowanceContext);
const verifyAllowance = wire => assertSignedTcapDepositAllowanceTransaction(wire, terms, 6, allowanceContext);

function signedAllowance(transaction = buildAllowance(), signers = [owner]) {
  transaction.sign(...signers);
  return transaction.serialize();
}

test("only the exact wallet-signed allowance is accepted for relay", () => {
  const wire = signedAllowance();
  assert(verifyAllowance(wire).verifySignatures());
  assert.throws(() => assertSignedTcapDepositAllowanceTransaction(wire, terms, 9, allowanceContext), /differs from/);
  assert.throws(() => assertSignedTcapDepositAllowanceTransaction(wire, terms, 6, { ...allowanceContext, blockhash: key(32).toBase58() }), /differs from/);
});

test("accepts the same approval with wallet-compiled legacy account ordering", () => {
  const original = buildAllowance().compileMessage();
  const repacked = TransactionMessage.decompile(original).compileToLegacyMessage();
  assert.notDeepEqual(repacked.serialize(), original.serialize());

  const transaction = new VersionedTransaction(repacked);
  transaction.sign([owner]);
  const wire = Buffer.from(transaction.serialize());
  assert.deepEqual(verifyAllowance(wire).serialize(), wire);
});

test("accepts supported wallet compute settings and preserves the signed allowance bytes", () => {
  const loadedAccountsLimit = Buffer.alloc(5);
  loadedAccountsLimit[0] = 4;
  loadedAccountsLimit.writeUInt32LE(64 * 1024 * 1024, 1);
  const transaction = buildAllowance();
  transaction.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units: 45_000 }));
  transaction.add(
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100n }),
    ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }),
    new TransactionInstruction({ programId: ComputeBudgetProgram.programId, keys: [], data: loadedAccountsLimit }),
  );

  const wire = signedAllowance(transaction);
  assert.deepEqual(verifyAllowance(wire).serialize(), wire);
});

test("rejects signed allowances that change the approved transfer authority or account privileges", () => {
  for (const [field, value] of Object.entries({
    amountBaseUnits: terms.amountBaseUnits + 1n,
    source: key(13),
    mint: key(14),
    fundingNoteCommitment: "0c".repeat(32),
    tokenProgram: TOKEN_2022_PROGRAM_ID,
  })) {
    const wire = signedAllowance(buildAllowance({ ...terms, [field]: value }));
    assert.throws(() => verifyAllowance(wire), undefined, field);
  }

  const readonlySource = buildAllowance();
  readonlySource.instructions[0].keys[0].isWritable = false;
  assert.throws(() => verifyAllowance(signedAllowance(readonlySource)));

  const differentPayer = buildAllowance();
  differentPayer.feePayer = payer.publicKey;
  assert.throws(() => verifyAllowance(signedAllowance(differentPayer, [payer, owner])));
});

test("rejects extra token or system actions and invalid compute settings", () => {
  const limit = ComputeBudgetProgram.setComputeUnitLimit({ units: 45_000 });
  const invalidBudget = (data, keys = []) => new TransactionInstruction({
    programId: ComputeBudgetProgram.programId, keys, data: Buffer.from(data),
  });
  for (const [label, instructions] of [
    ["duplicate allowance", [buildTcapDepositAllowance(terms, 6)]],
    ["extra system transfer", [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: key(16), lamports: 1 })]],
    ["duplicate compute limits", [limit, limit]],
    ["zero compute limit", [ComputeBudgetProgram.setComputeUnitLimit({ units: 0 })]],
    ["malformed compute price", [invalidBudget([3, 1])]],
    ["account-bearing compute instruction", [invalidBudget(limit.data, [{ pubkey: terms.mint, isSigner: false, isWritable: false }])]],
  ]) {
    const wire = signedAllowance(buildAllowance().add(...instructions));
    assert.throws(() => verifyAllowance(wire), undefined, label);
  }
});

test("rejects an invalid signature, a noncanonical wire, and extraneous static accounts", () => {
  const wire = signedAllowance();
  const tampered = Buffer.from(wire);
  tampered[1] ^= 1;
  assert.throws(() => verifyAllowance(tampered));
  assert.throws(() => verifyAllowance(Buffer.concat([wire, Buffer.from([0])])));
  assert.throws(() => verifyAllowance(buildAllowance().serialize({ requireAllSignatures: false })));

  const original = buildAllowance().compileMessage();
  for (const extraKey of [key(32), original.accountKeys.at(-1)]) {
    const message = new Message({
      header: { ...original.header, numReadonlyUnsignedAccounts: original.header.numReadonlyUnsignedAccounts + 1 },
      accountKeys: [...original.accountKeys, extraKey],
      recentBlockhash: original.recentBlockhash,
      instructions: original.instructions,
    });
    const transaction = new VersionedTransaction(message);
    transaction.sign([owner]);
    assert.throws(() => verifyAllowance(Buffer.from(transaction.serialize())));
  }
});

test("finds a finalized redemption by its exact instruction on root history, without any receipt", async () => {
  const signature = signMessage(messageFor("native"));
  const [approval, deposit] = buildTcapDepositPermitInstructions(terms, signature, payer.publicKey);
  const transaction = new Transaction({ feePayer: payer.publicKey, recentBlockhash: key(31).toBase58() }).add(approval, deposit);
  transaction.sign(payer);
  const confirmed = { slot: 103, version: 1, meta: { err: null }, transaction: { signatures: ["actual"], message: transaction.compileMessage() } };
  const calls = [];
  const connection = {
    getSignaturesForAddress: async (address, options, commitment) => {
      calls.push([address.toBase58(), commitment]); assert(address.equals(terms.fundingRoot));
      return [{ signature: "actual", slot: 103, err: null }, { signature: "other", slot: 101, err: null }];
    },
    getTransaction: async (expected, config) => {
      calls.push([expected, config.maxSupportedTransactionVersion]);
      return expected === "actual" ? confirmed : null;
    },
  };
  const redemption = await findTcapDepositPermitRedemption(connection, terms, signature);
  assert.equal(redemption.signature, "actual");
  assert.equal(redemption.slot, 103);
  assert.deepEqual(redemption.args, args);
  assert.deepEqual(calls, [[terms.fundingRoot.toBase58(), "finalized"], ["actual", 1]]);
  confirmed.meta.err = "InstructionError";
  const withoutApproval = new Transaction({ feePayer: payer.publicKey, recentBlockhash: key(31).toBase58() }).add(deposit);
  withoutApproval.sign(payer);
  confirmed.transaction.message = withoutApproval.compileMessage();
  assert.equal(await findTcapDepositPermitRedemption(connection, terms, signature), null);
});
