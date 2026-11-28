import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildTinDebitApprovalMessageV1, buildTinDebitOpeningMessageV1 } from "../../tsn-protocol/sdks/tsn-sdk/dist/gpru/tin-debit-opening.js";
import { buildTinDebitPreparationMessage } from "../../tsn-protocol/sdks/tsn-sdk/dist/canonical-message.js";

const require = createRequire(new URL("../../tsn-protocol/sdks/tsn-sdk/package.json", import.meta.url));
const nacl = require("tweetnacl");
const root = fileURLToPath(new URL("../../", import.meta.url));

test("SDK and Node share readable consent bytes, owner signatures and every opening field binding", () => {
  const key = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(51));
  const hex = n => BigInt(n).toString(16).padStart(64, "0");
  const packet = { version: 1, recordType: "tsn-gpru-tin-debit-opening-v1", leg: 0,
    authorizationCommitment: hex(33), routeKeyCommitment: hex(111), tokenId: 1, sequence: "2",
    previousMemoCommitment: hex(101), balance: "100", blinding: "17" };
  const approvalMessage = buildTinDebitApprovalMessageV1(packet.authorizationCommitment);
  const openingMessage = buildTinDebitOpeningMessageV1(packet);
  const approval = { ownerPublicKey: Buffer.from(key.publicKey).toString("hex"),
    signature: Buffer.from(nacl.sign.detached(approvalMessage, key.secretKey)).toString("hex") };
  const signedOpening = { ...packet, ownerPublicKey: approval.ownerPublicKey,
    signature: Buffer.from(nacl.sign.detached(openingMessage, key.secretKey)).toString("hex") };
  const result = spawnSync(path.join(root, ".venv/Scripts/python.exe"), [path.join(root, "scripts/tests/fixtures/tin-debit-readable-message.py")], {
    encoding: "utf8", input: JSON.stringify({ packet, approval, signedOpening }), timeout: 120_000, windowsHide: true,
    env: { ...process.env, PYTHONPATH: path.join(root, "tsn-protocol/services/tsn-node") },
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const checked = JSON.parse(result.stdout);
  assert.equal(checked.approval, new TextDecoder().decode(approvalMessage));
  assert.equal(checked.opening, new TextDecoder().decode(openingMessage));
  assert.equal(checked.rejectedMutations, 8);
  for (const text of [checked.approval, checked.opening]) {
    assert.ok(text.startsWith("TSN ") && text.includes("\n---\n"));
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f]/);
  }
  const preparation = buildTinDebitPreparationMessage({ senderTin: "1234567890", recipientTin: "2345678901",
    recipientDisplayName: "Bob", recipientDisplayNameSource: "owner-provided", recipientVerifiedCredentials: [],
    tokenMintAddress: "11111111111111111111111111111111", expiresAt: "1795620000" });
  assert.match(preparation, /Recipient Name: Bob\nRecipient Name Source: owner-provided\nRecipient Verified Credentials: None attached/);
});
