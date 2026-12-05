import { createRequire } from "node:module";
import { PublicKey } from "@solana/web3.js";
import { parseTokenAmountToBaseUnits } from "../../tsn-protocol/sdks/tsn-sdk/dist/canonical-message.js";

const sdkRequire = createRequire(new URL("../../tsn-protocol/sdks/tsn-sdk/package.json", import.meta.url));
const { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackMint } = sdkRequire("@solana/spl-token");

function readAddress(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return null;
  try {
    const address = new PublicKey(text);
    return address.toBase58() === text && !address.equals(PublicKey.default) ? address : null;
  } catch {
    return null;
  }
}

function reviewError(status, error, message) {
  return { status, body: { error, message } };
}

export async function reviewPublicPayoutV1(body, session, readMintAccount) {
  const { wallet, ownerTinIdentity } = session;
  const source = body?.source;
  if (source !== "tin" && source !== "wallet") {
    return reviewError(422, "PAYOUT_SOURCE_INVALID", "Choose a TIN balance or a connected wallet as the source.");
  }
  if (!readAddress(wallet)) {
    return reviewError(409, "BROWSER_WALLET_REQUIRED", "Connect your Solana wallet to review a payout.");
  }
  if (source === "tin" && !ownerTinIdentity) {
    return reviewError(403, "OWNER_TIN_IDENTITY_REQUIRED", "Open your TIN identity to review a TIN exit.");
  }

  const recipientWallet = readAddress(body.recipientWallet);
  const mint = readAddress(body.tokenMintAddress);
  const amount = typeof body.amount === "string" ? body.amount.trim() : "";
  if (!recipientWallet) return reviewError(422, "PAYOUT_RECIPIENT_INVALID", "Enter a valid recipient wallet address.");
  if (!mint) return reviewError(422, "PAYOUT_MINT_INVALID", "Enter a valid SPL token mint address.");
  if (amount.length > 64 || !/^\d+(?:\.\d+)?$/.test(amount)) {
    return reviewError(422, "PAYOUT_AMOUNT_INVALID", "Enter a positive amount as a plain decimal.");
  }

  let mintAccount;
  try {
    mintAccount = await readMintAccount(mint);
  } catch {
    return reviewError(503, "PAYOUT_MINT_READ_UNAVAILABLE", "The Solana RPC could not check this mint. Try again.");
  }
  if (session.wallet !== wallet || (source === "tin" && session.ownerTinIdentity !== ownerTinIdentity)) {
    return reviewError(409, "PAYOUT_REVIEW_SESSION_CHANGED", "The wallet session changed. Review the payout again.");
  }
  const tokenProgram = mintAccount?.owner;
  if (!tokenProgram?.equals(TOKEN_PROGRAM_ID) && !tokenProgram?.equals(TOKEN_2022_PROGRAM_ID)) {
    return reviewError(422, "PAYOUT_MINT_UNSUPPORTED", "Use a mint owned by a supported SPL token program.");
  }
  // XP's RPC gateway returns binary account data. Use SPL's decoder to verify the mint layout.
  let mintInfo;
  try {
    mintInfo = unpackMint(mint, mintAccount, tokenProgram);
  } catch {
    return reviewError(422, "PAYOUT_MINT_UNSUPPORTED", "The token mint account has invalid data.");
  }
  const { decimals, isInitialized } = mintInfo;
  if (!isInitialized || decimals > 18) {
    return reviewError(422, "PAYOUT_MINT_UNSUPPORTED", "Use an initialized SPL token mint with supported decimals.");
  }

  let amountBaseUnits;
  try {
    amountBaseUnits = parseTokenAmountToBaseUnits(amount, decimals);
  } catch (error) {
    return reviewError(422, "PAYOUT_AMOUNT_INVALID", error.message);
  }
  const destinationTokenAccount = getAssociatedTokenAddressSync(mint, recipientWallet, true, tokenProgram);
  return {
    status: 200,
    body: {
      source, recipientWallet: recipientWallet.toBase58(), destinationTokenAccount: destinationTokenAccount.toBase58(),
      tokenMintAddress: mint.toBase58(), decimals, amount, amountBaseUnits: amountBaseUnits.toString(),
      tokenProgram: tokenProgram.toBase58(),
      payoutAvailable: false,
    },
  };
}
