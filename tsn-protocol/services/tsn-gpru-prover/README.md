# GPRU Prover Service

The Rust service accepts an authenticated proving job with an exact ordered public statement. It selects the circuit from its operator-pinned registry, runs the matching native witness calculator and passes its WTNS file to the pinned Rapidsnark executable. It returns the existing Solana Groth16 encoding. Settlement authorization and independent verification belong to the TSN Node.

## Development status

Native proving requires Linux x86-64 with BMI2 and ADX. The loopback application interface stages credit, debit, epoch and exit inputs from authorized work and reads the matching protected snapshots. Epoch preparation loads the openings by commitment and reconstructs the selected transcript. Application proving is under integration test. The capability response reports preparation, application and fixture proving separately. Exit uses the retained 21-input native calculator when a matching exit key set is pinned. The retained registry leaves that key set unset and returns `EXIT_PROVING_ARTIFACTS_UNAVAILABLE` for exit proof jobs.

Build the Rust package with `cargo build --locked` and run its offline checks with `cargo test --locked`. [Native witness builder](tools/build-native-witness.sh) · [Rapidsnark builder](tools/build-rapidsnark.sh) · [Third-party notices](tools/rapidsnark-NOTICE.md)

## Configuration and contract

The registry selects artifacts by workflow. Its JSON pins each witness manifest and matching key metadata, and the Rapidsnark revision and executable digest. Relative paths resolve from the configuration file. Use read-only artifact storage. The [retained development configuration](config/retained-development.json) identifies the locally verified artifact paths and development keys.

The service uses these environment variables.

- `GPRU_PROVER_MANIFEST` selects the registry JSON.
- `GPRU_PROVER_STATE_DIR` selects a private, persistent state directory for one executor.
- `GPRU_PROVER_REQUESTER` identifies the authorized Node principal. `GPRU_PROVER_AUTH_KEY_HEX` holds its separate 32-byte HMAC key as 64 lowercase hexadecimal characters.
- `GPRU_PROVER_LISTEN_ADDR` defaults to `127.0.0.1:8170`. `GPRU_PROVER_MAX_ACTIVE_JOBS` defaults to one.
- `GPRU_PROVER_SNAPSHOT_DIR` selects the protected, root-indexed snapshot directory in application mode. It contains `tip-<root>.json`, `tcap-<root>.json`, `funding-<root>.json` and `credit-openings/<commitment>.json`. The Node supplies the authenticated chain context. The prover checks snapshot roots and resolves paths and openings locally. Use a private directory with trusted ownership and restrict access to the two local processes.
- `GPRU_PROVER_PREPARATION_KEY_HEX` is a separate 32-byte secret encoded as 64 lowercase hexadecimal characters. Keep it stable across restarts so the executor can reopen sealed preparations. Application and synthetic fixture modes use separate processes and require loopback.
- `GPRU_PROVER_FIXTURE_DIR` optionally points to an operator-controlled directory of synthetic input files and requires a loopback listener. A filename is the SHA-256 of its exact JSON bytes followed by `.json`. The file binds `jobId`, `workflow`, `circuit` and one input object. Use `witness` for prepared calculator inputs or `epoch` for an epoch capture. An epoch capture includes `address`, `seed`, `digest`, `count`, `tokenId` and `credits`. Each credit supplies its `sequence`, `epoch`, `amountCommitment`, `nullifier` and matching credit `opening`.

`GET /healthz` checks liveness. `GET /v1/capabilities` reports circuit identity, input count and availability. Preparation, job submission, job status and publication require `x-gpru-requester`, `x-gpru-auth-expires` and `x-gpru-signature`. The signature is lowercase hexadecimal HMAC-SHA-256 over the following bytes, with the final body digest supplied as 32 raw bytes. For a status request, hash the empty body.

```text
TSN_GPRU_JOB_AUTH_V1\n
<HTTP method>\n
<absolute HTTP path>\n
<requester>\n
<decimal Unix expiry>\n
<SHA-256 of exact request body>
```

1. `POST /v1/preparations` stages an application request and returns the ordered public inputs, Memo commitments, transition and protected input reference. The exact request can be replayed during its validity window. Changed bytes for that job conflict. `GET /v1/preparations/{job_id}` restores the same staged result for its authenticated requester.
2. The Node checks the statement against authorized work and signs `POST /v1/jobs`. The job includes `jobId`, `workId`, `workStateVersion`, `workflow`, `circuit`, `attempt`, `expiresAt`, `publicInputs`, `memoCommitments`, `privateInputRef` and `resultFormat`. Use `solana_groth16`. The service matches the approval against staged state before starting the witness calculator and checks the ordered inputs in both WTNS and the Rapidsnark output.
3. `GET /v1/jobs/{job_id}` returns the current attempt, its approved `statementPublicInputs`, `memoCommitments` and `privateInputRef`, and its outcome. A completed proof carries `publicInputs`, `proofA`, `proofB` and `proofC`. The Node independently verifies the proof against its pinned key and the current chain context.
4. After verification and a fresh context check, the Node calls `POST /v1/preparations/{job_id}/publish` with `attempt` and `privateInputRef`. The service requires the matching completed attempt before publishing the credit opening and root-indexed candidate. A later job selects a snapshot using the chain-confirmed root.

An identical submission returns the stored job. A retry of a retryable attempt advances the attempt number and preserves the approved statement, work version and input reference. The persistent ledger records interrupted active jobs on restart. Per-job input and WTNS files are scoped to a private Linux shared-memory directory and child diagnostics are discarded.

The service handles private funding notes and debit openings. A valid credit proof attests to membership under the approved TIP root. The intended hidden recipient and plaintext recovery record depend on trusted application preparation. Keep the service inside the same trust boundary as the Node during the trial.

Exit uses application mode. `inputs.exit` takes the SDK's private `context` and detached `approval`, plus the independently authenticated `senderTin`, `senderRoute`, `oldRoot`, `tipRoot`, `rootSequence`, `currentSlot`, registered `asset`, and `expectedDeploymentCommitment`. The Prover validates consent, canonical destination, current head opening and nullifier, and prepares the compact encrypted Memo. The preparation deadline is bounded by the owner's approval expiry. Exit uses its own R1CS and 21-input verification key with 22 IC points. The local [development setup](../../programs/gpru/circuits/hidden_head_tin_exit_v1/tools/setup-dev.mjs) generates an exit-specific key set from a reviewed prepared Powers of Tau file. Enrolled verification and the Receiver/Mother/Cranker execution path are separate integration steps.
