# TSN SDK

The TSN SDK is the application interface to the Transfer Settlement Network.

## What Is This?

Apps and services use this SDK to interact with TSN.

The SDK should be the place where TSN transaction construction, PDA derivation, authorization helpers, quote helpers, and settlement calls live.

## Why It Exists

Frontend apps should not need to understand TSN internals.

They should call SDK methods instead of manually building instructions or deriving program accounts.

## Responsibilities

- Resolve TSN routes.
- Build TSN transactions and instructions.
- Derive TSN PDAs.
- Create payment authorization payloads.
- Submit mempool work.
- Read settlement status.
- Support TIP resolution where TSN needs identity context.
- Expose safe helpers for Cranker and backend services.

## Important Rules

- Do not move TSN transaction-building logic into React components.
- Do not expose private settlement payloads in logs.
- Keep browser-safe and server-only APIs clearly separated.
- Rebuild the SDK after changing source files. Its build clears generated `dist` and uses forced TypeScript compilation so retired exports cannot survive an incremental build.

## Development

```bash
npm --prefix tsn-sdk install
npm --prefix tsn-sdk run build
```

## Related Docs

- `docs/TSN-COMMITMENT-SETTLEMENT.md`
- `docs/INTEGRATION.md`
- `docs/CRANKER.md`

## Private Channel pilot

Use `@trustlink/tsn-sdk/private-channel` to read a pinned pilot route and prepare its unsigned wallet deposit. The SDK derives the accounts, reads the finalized channel and verifier together, and converts the decimal amount to base units using the registered mint.

```ts
import { prepareChannelDeposit, readChannelContext } from "@trustlink/tsn-sdk/private-channel";

const route = { mint, channelId, circuitCommitment, keyCommitment };
const context = await readChannelContext(connection, route);

const { transaction, amountBaseUnits } = await prepareChannelDeposit(connection, {
  ...route,
  depositor: walletPublicKey,
  amount: "0.01",
  fundingNoteCommitment: authorizedChannelFundingCommitment,
});
```

The authorized commitment must bind the same amount, private recipient position and key, and ordered Memo pair used by the checkpoint. Trusted pilot tooling can derive that public commitment and funded leaf with `deriveChannelFundingNote` from an already authorized binding. Keep the note opening in the protected witness workflow. Verifier enrollment, channel initialization, Memo publication and checkpoint instruction builders are also in the channel module.

The deposit funds the channel vault. Crediting an enrolled TIN requires a separate proof and finalized checkpoint. XP's current payment flow uses native credit while channel enrollment, checkpoint dispatch and owner recovery are in development.

## Prepare a funded credit

The experimental first-release v1 credit path uses `tcap_funded_note_v1`. Create one private note with `createFundingNoteV1()` and sign the canonical payment message containing its commitment. Submit `buildPaymentAuthorizationIntentRequest` with that message, signature and private note through restricted `/intents` ingress. Receiver stores authorization work. Node validates the signed identity, asset and source funds before publishing `FUNDING_READY`. Keep the secret and blinding in protected state and out of logs and public receipts.

Use `waitForTsnFundingReadiness` with the authenticated application's status reader and optional abort signal. Its ready result describes Receiver coordination; fetch the owner-authenticated deposit preparation from Node `/network/funding/readiness` using the original work ID, sender public key and canonical message signature. `assertTsnFundingReadiness` validates its version, expiry, signed amount, original note and canonical deposit accounts. The reference XP enables an explicit **Ready to approve funding** button only while readiness matches the original work and remains unexpired; its idle expiry timer disables the approval action. Cancelling before funding approval stops the local approval workflow; it does not remove the already stored signed intent or extend its original expiry.

When the user approves funding, call `createTsnFundingDepositPermit` with the original request and verified readiness. Check the note-specific SPL allowance with `prepareTcapDepositAllowance`. If needed, ask the wallet to sign the exact `ApproveChecked` transaction built by `buildTcapDepositAllowanceTransaction` and submit it immediately. The wallet pays that transaction's fee. Ask the same wallet to sign the detached permit message and pass its signature to `buildCompleteTsnFundingRequest`. Submit the result to `/network/funding/complete` for the original intent.

Cranker verifies the Node attestation, fetches the deposit transaction's fresh blockhash and signs as payer. The durable checkpoint identifies that exact attempt. TCAP checks the permit and its live allowance, transfers the approved amount and creates a permanent redemption receipt in one transaction. Reuse the exact signed permit if the completion response is lost. Check the original work and finalized redemption before creating a new payment. Finalized funding enables a separate TIN credit and owner recovery. [Payment guide](../../tsn-docs/sdk/payment-guide.mdx)

The permit SDK and browser builds and their offline tests use synthetic approvals and RPC fixtures. Devnet funding and linked credit still require deployment and live verification. [December 10 validation](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/references/TSN-OPERATOR-GUIDE-20261105.md#tcap-one-time-deposit-permit-december-10-2026)

The current serializer uses a 905-byte `buildTsnTinCreditV1Instruction` with sixteen TSNP accounts and thirteen proof inputs. Amount is represented by a blinded commitment, reserve/global funding accounts are readonly, and the shared-root/epoch accounts bind the transition. A single funded note supports credit; separate aggregate-accounting builders support leased Node work; historical 825/857-byte receipts and 905-byte receipts under the former selector remain independently readable. New circuit/key and epoch verifier activation are required; fixture/build tests do not prove live execution. See [ABI](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/laboratory/credit-abi.md).

## Read a TIN balance

`loadTinOwnerBalanceV1` from `@trustlink/tsn-sdk/tin-owner-balance` performs the complete owner read. Supply a Solana connection, connected wallet, TIN and authenticated owner identity client. The SDK requests the one-time identity challenge, validates its wallet/TIN binding and the TIP registry, unlocks the owner seed locally, and verifies the finalized encrypted credit history. XP only supplies transport and renders the result.

```ts
import { loadTinOwnerBalanceV1 } from "@trustlink/tsn-sdk/tin-owner-balance";

const balance = await loadTinOwnerBalanceV1({
  connection, ownerWallet: wallet, tin, identityClient,
});
```

`identityClient.post(path, body)` connects to the existing owner identity service at `/owner-tin-identity-challenge` and `/owner-tin-identity`. In protocol-tests, these paths are relative to `/api/tsn/sdk` and require its wallet session and CSRF headers. Applications that already hold the verified owner context can supply `registry`, `programId` and `displayName` instead of `identityClient`. The SDK still checks that context against the finalized account and wallet.

Results contain `tokenBalances` with exact `balanceBaseUnits` strings, governed `mint` and `decimals`, plus owner/global sequence and action count. Incomplete or unsupported history rejects the read. TCAP maintains the shared root and reserve liabilities; encrypted owner actions are recovered from transaction Memos. Recovery requires correctly constructed owner ciphertext and does not confer spending or payout authority.

The history reader recognizes finalized historical twelve-input receipts and current thirteen-input funded receipts. `fundingProofVersion` distinguishes those forms; historical recovery does not supply an old deposit or settlement runtime fallback.

Authorization reuse is opt-in with `cacheAuthorization: true`. Cached signatures stay in device memory; the seed is decrypted per read and erased afterward. The SDK invalidates access on wallet disconnect/account events. Call `clearTinOwnerBalanceAccessV1(wallet)` on application logout or when using an adapter without those events. The reusable seed signature never enters HTTP requests; only the one-time lookup signature goes to the identity service.

## Prepare a transfer while the recipient is offline

**TIN-Debit integration, November 24:** the current SDK, Node, Receiver and Cranker share the 26-input contract and two 582-byte compact Memos. The client provides owner-authenticated preparation, local sender-opening recovery, separate approval/disclosure consent and exact-request retry state; XP presents its debit action and status. Circuit/proving verification and deployed/live evidence remain separate. The earlier twenty-input helper names below describe historical offline work; use the current TIN-Debit client section and canonical contract for integration.

`withTinOwnerTransferOpeningV1` from `@trustlink/tsn-sdk/tin-owner-balance` reuses owner authentication and finalized supported credit history to recover the sender's selected private balance and blinding. Supply the asset and sender leg `0`, authorization commitment, expected shared root/global sequence and TIP route root alongside the existing owner-balance parameters. Its callback receives a canonical opening packet for separate `signTinTransferOpeningV1` disclosure consent; sender payment approval remains a distinct signature. The seed stays local, and the packet discloses only the selected sender opening to its preparer. Recipient opening/signature access is excluded, and existing deposit credit and display-balance behavior are unchanged.

The root SDK export provides transfer commitment/approval helpers and `recoverGpruTransferOwnerOpeningV1`. Transfer preparation authenticates the recipient's stored point and applies the same homomorphic increment used by deposit credit, so the recipient can remain offline. Sender and later recovered balances use u128 while amounts remain u64; the unopened recipient's lifetime bound relies on canonical root lineage, not a local numeric recipient range proof.

The recovery helper accepts one encrypted transfer Memo, the registered owner keys, an authenticated predecessor opening, the expected leg and the exact twenty-scalar public statement. The caller must independently verify that Groth16 statement before recovery. It checks the Memo hash, leg-specific successor fields, private amount/action relations and reconstructed balance point; it does not verify a finalized receipt or discover live transfer history. The recipient performs this recovery later, after preparation. See the [offline-recipient checkpoint](https://github.com/bigdreamsweb3/trustlink-pay/blob/main/docs/laboratory/experiments/EXP-20261123-offline-recipient-transfer.md) for the command, lineage assumption and remaining integration requirements. No payment ingress, transaction builder or XP transfer flow is enabled by these helpers.

## Recurring Mandates (Planned, Disabled)

The SDK includes a disabled foundation for recurring mandate contracts and verified provider validation.

- Recurring mandates are currently blocked by feature flags and fail closed by default.
- No production payment path should consume or execute recurring mandates in this repository.
- TSN_TEST_PROVIDER is only permitted on Devnet and is rejected on mainnet-beta.
- Recurring mandate state must reference only commitments, not subscriber TINs, wallet addresses, or ZK-PRU secrets.
- Verified providers must be ACTIVE, recurring enabled, and support the requested token mint.
- A mock Devnet-only provider fixture exists for tests and development only.

This folder is intentionally isolated from the main TSN payment execution path:

- `src/recurring` contains mandate serialization and validation helpers.
- The recurring feature remains disabled by default.
- No token transfer or delegate approval logic is implemented in this foundation.

## TIN-Debit client

`sendTinDebitV1` from `@trustlink/tsn-sdk/tin-debit` prepares a sender debit and offline recipient credit. Supply a stable `paymentId` and an empty private `retryState` object, retain that object in device memory, and reuse both on a lost response. The client authenticates preparation, recovers the sender opening locally, requests separate payment/disclosure consent, then stores the exact request before submission. A concurrent call or changed intent fails; retries request no new randomness or signatures. Do not log or persist `retryState.requestJson`, which contains the approved sender opening. Clear sensitive state after confirmed recovery; a page/session loss requires checking the original work before another approval.

The recipient remains offline and supplies no opening or signature. `withTinOwnerDebitOpeningV1` and `signTinDebitOpeningV1` expose the lower-level sender consent path, while `recoverGpruTinDebitOwnerOpeningV1` validates later owner records against an independently authenticated statement and predecessor. Existing wallet deposit-credit APIs remain unchanged. Builds and synthetic checks do not prove deployed verifier compatibility or a live payment.
