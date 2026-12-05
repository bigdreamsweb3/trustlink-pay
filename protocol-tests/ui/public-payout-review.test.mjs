import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { reviewPublicPayoutV1 } from "./public-payout-review.mjs";

const sender = new PublicKey(new Uint8Array(32).fill(1));
const recipient = new PublicKey(new Uint8Array(32).fill(2));
const mint = new PublicKey(new Uint8Array(32).fill(3));
const require = createRequire(new URL("../../tsn-protocol/sdks/tsn-sdk/package.json", import.meta.url));
const { MintLayout, MINT_SIZE, TOKEN_2022_PROGRAM_ID: token2022Program, TOKEN_PROGRAM_ID: tokenProgram } = require("@solana/spl-token");
const associatedProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const request = {
  source: "wallet",
  recipientWallet: recipient.toBase58(),
  tokenMintAddress: mint.toBase58(),
  amount: "9007199254.740993",
};

function mintAccount(owner = tokenProgram, isInitialized = true) {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({
    mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 0n, decimals: 6, isInitialized,
    freezeAuthorityOption: 0, freezeAuthority: PublicKey.default,
  }, data);
  return { owner, data };
}

test("both sources review the exact amount and canonical recipient account without changing the session", async () => {
  const expectedAta = PublicKey.findProgramAddressSync(
    [recipient.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], associatedProgram,
  )[0].toBase58();
  for (const source of ["tin", "wallet"]) {
    const session = { wallet: sender.toBase58(), ownerTinIdentity: source === "tin" ? { tin: "1234567890" } : null };
    const original = structuredClone(session);
    const result = await reviewPublicPayoutV1({ ...request, source }, session, async (address) => {
      assert.ok(address.equals(mint));
      return mintAccount();
    });
    assert.deepEqual(result, {
      status: 200,
      body: {
        ...request, source, destinationTokenAccount: expectedAta, amountBaseUnits: "9007199254740993",
        decimals: 6, tokenProgram: tokenProgram.toBase58(), payoutAvailable: false,
      },
    });
    assert.deepEqual(session, original);
  }
});

test("Token-2022 uses its token program in the ATA and preserves a max u64 amount", async () => {
  const session = { wallet: sender.toBase58() };
  const amount = "18446744073709.551615";
  const result = await reviewPublicPayoutV1({ ...request, amount }, session, async () => mintAccount(token2022Program));
  const expectedAta = PublicKey.findProgramAddressSync(
    [recipient.toBuffer(), token2022Program.toBuffer(), mint.toBuffer()], associatedProgram,
  )[0].toBase58();
  assert.equal(result.status, 200);
  assert.equal(result.body.destinationTokenAccount, expectedAta);
  assert.equal(result.body.tokenProgram, token2022Program.toBase58());
  assert.equal(result.body.amountBaseUnits, "18446744073709551615");
});

test("missing wallet, missing TIN, or invalid input stop before the RPC", async () => {
  const walletSession = { wallet: sender.toBase58() };
  const cases = [
    [request, {}, "BROWSER_WALLET_REQUIRED"],
    [{ ...request, source: "tin" }, walletSession, "OWNER_TIN_IDENTITY_REQUIRED"],
    [{ ...request, source: "direct-transfer" }, walletSession, "PAYOUT_SOURCE_INVALID"],
    [{ ...request, recipientWallet: "11111111111111111111111111111111" }, walletSession, "PAYOUT_RECIPIENT_INVALID"],
    [{ ...request, tokenMintAddress: "invalid" }, walletSession, "PAYOUT_MINT_INVALID"],
    [{ ...request, amount: "1e2" }, walletSession, "PAYOUT_AMOUNT_INVALID"],
    [{ ...request, amount: 1.5 }, walletSession, "PAYOUT_AMOUNT_INVALID"],
  ];
  let reads = 0;
  for (const [body, session, error] of cases) {
    const result = await reviewPublicPayoutV1(body, session, async () => {
      reads += 1;
      return mintAccount();
    });
    assert.equal(result.body.error, error);
  }
  assert.equal(reads, 0);
});

test("invalid mint state, overprecision and u64 overflow fail closed", async () => {
  const session = { wallet: sender.toBase58() };
  for (const data of [null, { ...mintAccount(), data: Buffer.alloc(0) }, mintAccount(sender), mintAccount(tokenProgram, false)]) {
    assert.equal((await reviewPublicPayoutV1(request, session, async () => data)).body.error, "PAYOUT_MINT_UNSUPPORTED");
  }
  for (const amount of ["0", "0.0000001", "18446744073709.551616"]) {
    assert.equal((await reviewPublicPayoutV1({ ...request, amount }, session, async () => mintAccount())).body.error, "PAYOUT_AMOUNT_INVALID");
  }
});

test("a wallet or TIN change during the mint read invalidates the preview", async () => {
  for (const source of ["tin", "wallet"]) {
    const session = { wallet: sender.toBase58(), ownerTinIdentity: { tin: "1234567890" } };
    const result = await reviewPublicPayoutV1({ ...request, source }, session, async () => {
      if (source === "tin") session.ownerTinIdentity = null;
      else session.wallet = recipient.toBase58();
      return mintAccount();
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.error, "PAYOUT_REVIEW_SESSION_CHANGED");
  }
});

test("an unavailable mint read returns a review error", async () => {
  const result = await reviewPublicPayoutV1(request, { wallet: sender.toBase58() }, async () => {
    throw new Error("provider connection failed");
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.error, "PAYOUT_MINT_READ_UNAVAILABLE");
});
