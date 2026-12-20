# api / handlers

## Owner funding approval

`post_funding_readiness` authenticates the original privately stored wallet message signature and returns `{workId,stateVersion,authorizationPayloadCommitment,expiresAt,depositAccounts,amountBaseUnits}` only for current `FUNDING_READY` authorization. `post_complete_funding` takes those identity/version/commitment fences plus the original authorization signature, exact signed wire and tuple; it checks the deposit locally before forwarding Receiver's atomic internal attachment. Exact signed retries retain the same work, while a changed wire or stale fence is refused. These handlers depend on explicit Receiver transport, signature verification and immutable deposit validators; no service credentials reach browser callers.

Once Receiver acknowledges the exact signed deposit in `RECEIVED`, the handler signals the local signed-funding worker. Receiver's durable wake still handles missed responses and other Nodes. With `TSN_LOCAL_FLOW_LOGS` enabled, completion records the work ID, owner lookup and authentication time (`owner_lookup_ms`), and the Receiver attachment request and response time (`receiver_attach_ms`). No signed bytes or owner data enter those logs.

Malformed payment/readiness/completion schemas return a generic 422 error without echoing private input. Owner failures return 403, readiness/version conflicts return 409, invalid signed deposits return 422, and an unavailable attachment response returns 503 with a retry-now-or-reconcile sentence. A Receiver refusal returns an owner-readable sentence with the known status for its reason (WORK_NOT_FOUND 404, permit-expiry or permit-binding mismatches 422, other reasons the Receiver status) instead of an opaque code. With TSN_LOCAL_FLOW_LOGS enabled, funding_attachment_refusal logs one gated line carrying only the Receiver status and a fixed reason identifier; unrecognized or prose bodies are logged as UNRECOGNIZED and never persisted. [Message table](funding_attachment_message.py) · [Refusal classifier](funding_attachment_refusal.py) The staged ASGI/component tests exercise these projections and fences without starting services.

Before the first attachment, Node reads confirmed block height with the signed wire's `minContextSlot`. A margin below 40 blocks returns `409 FUNDING_BLOCKHASH_TOO_OLD_BEFORE_ATTACHMENT`; an unavailable height returns `503 FUNDING_BLOCK_HEIGHT_UNAVAILABLE_BEFORE_ATTACHMENT`. Both return before Node calls Receiver to attach the wire. A matching deposit already attached to Receiver skips this freshness check so exact retries can recover its receipt.

## Funding blockhash issuance

`get_network_recent_blockhash` preserves `{recentBlockhash,lastValidBlockHeight,contextSlot}` from one canonical confirmed RPC response. Before returning it, the handler requires confirmed `isBlockhashValid` and `getBlockHeight` checks at nondecreasing minimum slots and at least 100 remaining blocks. It retries at most three unsigned candidates with four-second per-endpoint reads; failure returns a generic 503 asking the caller to retry before signing. The normal response performs three RPC operations, with up to nine on complete retries, so it adds two reads and their latency to the previous single-read endpoint. This is preparation headroom rather than a guarantee that a later wallet approval or queued submission remains valid.

Only the existing `TSN_LOCAL_FLOW_LOGS` gate enables timestamped candidate/issuance diagnostics. Logs include the decoded-byte hash fingerprint, issuing/checked slots, observed height and remaining margin, with fixed refusal categories; they exclude raw blockhashes, signed wires, provider URLs and underlying RPC errors. The handler depends on the explicit RPC/logging ports and strict [Solana response components](../../networking/solana/README.md). It never changes an already signed transaction; Cranker's separate 20-block send check and exact receipt reconciliation remain required. The deposit RPC family tests cover the response contract, retries, uncertain/malformed reads, context regression and logging gate offline.

Expose the existing typed HTTP operations, worker authentication, and sanitized validation errors. The package entry point exports the canonical implementations; each authored function has its own source file.

Inputs, outputs, dependency types and raised exceptions are recorded per component in [the contract map](../../core/component_contracts.json). Functions retaining no runtime dependencies are directly reusable. A stateful function accepts its narrow `Dependencies` port; production binds that port through `NodeRuntime`.

## Public components

- [wake_receiver_verification](wake_receiver_verification.py): Wake the verifier after Receiver commit; carries no work payload.
- [private_payment_validation_error](private_payment_validation_error.py): Private payment validation error. See the named validation/return operations in its dedicated implementation.
- [create_settlement_authorization](create_settlement_authorization.py): Reverify the exact stored transition for the current Cranker lease.
- [mempool_status](mempool_status.py): Mempool health check and current epoch info.
- [consume_threshold_access_nonce](consume_threshold_access_nonce.py): Verify wallet + device authorization and atomically consume its nonce.
- [post_intent](post_intent.py): Persist a payment intent at Receiver ingress for asynchronous Node verification.
- [get_network_recent_blockhash](get_network_recent_blockhash.py): Return a sender-signable blockhash from the RPC this Node uses for verification.
- [list_intents](list_intents.py): List intents. See the named validation/return operations in its dedicated implementation.
- [update_intent_status](update_intent_status.py): Update intent status. See the named validation/return operations in its dedicated implementation.
- [list_pending_intent_work](list_pending_intent_work.py): Pending payment-intent submissions for crankers to create on chain.
- [get_metrics](get_metrics.py): Get metrics. See the named validation/return operations in its dedicated implementation.
- [post_cranker_heartbeat](post_cranker_heartbeat.py): Post cranker heartbeat. See the named validation/return operations in its dedicated implementation.
- [get_settlement_networks](get_settlement_networks.py): Return the admitted external routes; none are enabled in the current runtime.
- [get_network_overview](get_network_overview.py): Get network overview. See the named validation/return operations in its dedicated implementation.
- [get_epoch_status](get_epoch_status.py): Get epoch status. See the named validation/return operations in its dedicated implementation.
- [close_epoch](close_epoch.py): Manually close the current epoch, archive it, and roll unresolved work forward.

## Verification and replacement

Run `python -m testing.run_suite` from the Node directory for the complete offline suite, or select the relevant unittest family under `tests/`. Supply synthetic dependencies to exercise a component directly; use an awaited mock only for an async port. Preserve the signature, errors and transaction/response projection when replacing a component, then verify its direct consumers. Update this README and the contract map when ownership or an interface changes.

## TIN-Debit preparation and ingress

`prepare_tin_debit_request` checks a short-lived registered-owner signature before returning the two route commitments, governed asset decimals and proof context. `post_tin_debit` validates both sender signatures, binds their authorization and forwards the exact private request through authenticated Receiver ingress. An identical durable request returns its existing status before current-route/prover work; changed bodies conflict. Models forbid unknown fields and bound their encodings. Generic private-route validation responses omit input values. Recipient approval/opening is never requested.

The [debit package](../../settlement/debit/README.md) owns context checks, witness construction, proving, public projection, lease authorization and Mother-message validation. NodeRuntime binds both handlers. The canonical contract and tests define source behavior; deployment and chain results remain separate.
