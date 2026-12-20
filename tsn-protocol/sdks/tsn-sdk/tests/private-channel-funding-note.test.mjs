import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { GPRU_FUNDING_FIELD_MODULUS } from "../dist/gpru/funding-note.js";
import { deriveChannelFundingNote } from "../dist/private-channel-funding-note.js";

// Independent vector from the checkpoint research fixture's first deposit.
const memos = [0, 1].map(side => Buffer.concat([0, 1].map(part =>
  createHash("sha512").update(`TSN checkpoint fixture first mint ${side} ${part}`).digest())));
const fixture = {
  scope: 8880502659183383034805369060737801246521673920803607857943793325617n,
  asset: 1n,
  recipientPosition: 0x1ab082n,
  recipientKey: {
    x: 18993363514405061834613697834824465322813496539208359910815022452997945338652n,
    y: 9440985529246192888763537894434790852319288747710970092914097595750545399081n,
  },
  memos,
  amount: 100n,
  fundingSecret: 901n,
  salt: 8921342925614278739305233053454869360897652n,
};

test("derives the checkpoint fixture's two public funding commitments", () => {
  const commitments = deriveChannelFundingNote(fixture);
  assert.deepEqual(commitments, {
    noteCommitment: 10015099503676755589553818089626853023264769384568897167392671520783651713661n,
    fundedLeaf: 12262975044500238726448190123450811438298811703773380831673783286810549045785n,
  });
  const reversed = deriveChannelFundingNote({ ...fixture, memos: [memos[1], memos[0]] });
  assert.notEqual(reversed.noteCommitment, commitments.noteCommitment);
  assert.notEqual(reversed.fundedLeaf, commitments.fundedLeaf);
});

test("rejects malformed funding inputs and a non-subgroup recipient key", () => {
  for (const [changes, pattern] of [
    [{ scope: GPRU_FUNDING_FIELD_MODULUS }, /Channel scope/],
    [{ asset: 1n << 32n }, /Asset/],
    [{ recipientPosition: 1n << 32n }, /Recipient position/],
    [{ amount: 1n << 64n }, /Funding amount/],
    [{ fundingSecret: 0n }, /Funding secret/],
    [{ salt: 0n }, /Funding salt/],
    [{ memos: [memos[0], new Uint8Array(127)] }, /exactly 128 bytes/],
    [{ recipientKey: { x: 0n, y: GPRU_FUNDING_FIELD_MODULUS - 1n } }, /subgroup point/],
  ]) {
    assert.throws(() => deriveChannelFundingNote({ ...fixture, ...changes }), pattern);
  }
});
