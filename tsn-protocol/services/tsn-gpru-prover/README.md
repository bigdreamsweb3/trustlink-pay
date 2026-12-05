# GPRU Prover Service

The Rust service accepts an authenticated proving job with an exact ordered public statement. It selects the circuit from its operator-pinned registry, runs the matching native witness calculator and passes its WTNS file to the pinned Rapidsnark executable. It returns the existing Solana Groth16 encoding. Settlement authorization and independent verification belong to the TSN Node.

## Development status

The current service supports synthetic fixtures on Linux x86-64 hosts with BMI2 and ADX. In fixture mode, the Rust epoch adapter reconstructs the accounting witness from a captured credit transcript and its openings. Credit and debit fixtures supply prepared calculator inputs. The capability response distinguishes fixture proving from settlement proving. Exit exposes its 21-input witness calculator capability and returns `EXIT_PROVING_ARTIFACTS_UNAVAILABLE` for proof jobs.

Build the Rust package with `cargo build --locked` and run its offline checks with `cargo test --locked`. [Native witness builder](tools/build-native-witness.sh) · [Rapidsnark builder](tools/build-rapidsnark.sh) · [Third-party notices](tools/rapidsnark-NOTICE.md)

## Configuration and contract

The registry selects artifacts by workflow. Its JSON pins each witness manifest and matching key metadata, and the Rapidsnark revision and executable digest. Relative paths resolve from the configuration file. Use read-only artifact storage. The [retained development configuration](config/retained-development.json) identifies the locally verified artifact paths and development keys.

The service uses these environment variables.

- `GPRU_PROVER_MANIFEST` selects the registry JSON.
- `GPRU_PROVER_STATE_DIR` selects a private, persistent state directory for one executor.
- `GPRU_PROVER_REQUESTER` identifies the authorized Node principal. `GPRU_PROVER_AUTH_KEY_HEX` holds its separate 32-byte HMAC key as 64 lowercase hexadecimal characters.
- `GPRU_PROVER_LISTEN_ADDR` defaults to `127.0.0.1:8170`. `GPRU_PROVER_MAX_ACTIVE_JOBS` defaults to one.
- `GPRU_PROVER_FIXTURE_DIR` optionally points to an operator-controlled directory of synthetic input files and requires a loopback listener. A filename is the SHA-256 of its exact JSON bytes followed by `.json`. The file binds `jobId`, `workflow`, `circuit` and one input object. Use `witness` for prepared calculator inputs or `epoch` for an epoch capture. An epoch capture includes `address`, `seed`, `digest`, `count`, `tokenId` and `credits`. Each credit supplies its `sequence`, `epoch`, `amountCommitment`, `nullifier` and matching credit `opening`.

`GET /healthz` checks liveness. `GET /v1/capabilities` reports circuit identity, input count and availability. `POST /v1/jobs` submits a job. `GET /v1/jobs/{job_id}` returns its current attempt and outcome. Both job endpoints require `x-gpru-requester`, `x-gpru-auth-expires` and `x-gpru-signature`. The signature is lowercase hexadecimal HMAC-SHA-256 over the following bytes, with the final body digest supplied as 32 raw bytes. For a status request, hash the empty body.

```text
TSN_GPRU_JOB_AUTH_V1\n
<HTTP method>\n
<absolute HTTP path>\n
<requester>\n
<decimal Unix expiry>\n
<SHA-256 of exact request body>
```

Jobs include `jobId`, `workId`, `workStateVersion`, `workflow`, `circuit`, `attempt`, `expiresAt`, `publicInputs`, `memoCommitments`, `privateInputRef` and `resultFormat`. The result format is `solana_groth16`. The service checks the ordered inputs in both WTNS and the Rapidsnark output. A completed result carries `publicInputs`, `proofA`, `proofB` and `proofC`.

An identical submission returns the stored job. A retry of a retryable attempt advances the attempt number and preserves the approved statement, work version and input reference. The persistent ledger records interrupted active jobs on restart. Per-job input and WTNS files are scoped to a private Linux shared-memory directory and child diagnostics are discarded.
