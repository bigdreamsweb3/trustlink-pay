# Research and experiment register

- [EXP-20261209: Private Channel balance validity batch](EXP-20261209-private-channel-validity-batch.md) tests signed private transfers, funded issuance and burn entitlement, and records the proposed TCAP checkpoint and payout boundary.

- [EXP-20261124: TIN-Debit readiness](EXP-20261124-tin-debit-readiness.md) records current offline SDK/Receiver/Cranker checks, the corrected Memo-length decoder, and circuit/domain/service blockers to live execution.

- [EXP-20261107: private credit and complete epoch accounting](EXP-20261107-private-credit-epoch.md) records current amount commitment/pool/epoch contracts, real local proofs/native verification, offline coordination/recovery and missing SBF/activation/privacy checks.

Experiments preserve observations, failures and conclusions with bounded evidence. They do not infer deployment from a compilation or invent missing dates. Existing research remains at its original paths, with [historical classifications](../../historical-archive/README.md) preventing superseded models from directing current integrations.

- [EXP-20261123: offline-recipient transfer](EXP-20261123-offline-recipient-transfer.md) records the sender-only approval/opening contract, authenticated recipient-point credit and later encrypted owner recovery. The earlier [two-opening core](EXP-20261123-private-transfer-core.md) and [participating-owner recovery](EXP-20261123-transfer-owner-recovery.md) remain historical test checkpoints, superseded for operational design.
- [EXP-20261102: hidden-head development setup reuse](EXP-20261102-hidden-head.md) records matching circuit artifacts, key verification, local proof tests, four program builds and a dated chain preflight.
- [EXP-20261102: verifier initialization packet limit](EXP-20261102-verifier-initialization.md) records the unusable full-key initializer, its staged replacement, signer/account observations and setup validation.
- [EXP-20261102: successful staged TIN finalization](EXP-20261102-tin-staged-finalization.md) maps six independently finalized Devnet transactions, account/rent effects and the remaining credit boundary.
- [EXP-20261102: first finalized native-credit baseline](EXP-20261102-native-credit-baseline.md) maps 93 public fields, the accepted proof/atomic root update, recomputed funding correlation and a protocol for comparing the next credit.
- [EXP-20261103: native-credit linkability](EXP-20261103-native-credit-linkability.md) reconstructs the actual first credit's public recipient registry/root, verifies fourteen offline correlation controls and assesses the proposed one-transaction/unlinking options.
- [EXP-20261103: funded-note credit](EXP-20261103-funded-note-credit.md) records the proof-enforced funded membership, exact asset/amount and private-secret nullifier replacement, local tests and pending operator activation.
- [EXP-20261101: Memo delta binding](EXP-20261101-delta-binding.md) records the source mismatch, the revised circuit relation and remaining verification requirements.

## Experiment record contract

Record an identifier, known date/period, question, problem, hypothesis, initial proposal, tools/versions, setup and procedure, observations, failures, root-cause analysis, conclusion, decision, outcome and supporting evidence. Label a reconstructed question or rationale as interpretation when no original notebook exists. Use successful, inconclusive or abandoned only for the experiment's stated objective, not the whole protocol.

Record expected versus observed behavior separately. Distinguish source inspection, offline unit tests, simulation, build, local proof, chain account observation and confirmed settlement. Preserve unsuccessful attempts and explain their actual consequences. Never include raw private payloads, credentials, secret keys, replayable service tokens or complete witness contents in the published record.

For older experiments, start with the [existing historical runbooks](../../historical-archive/README.md). The independent research publication series includes papers predating current terminology; a Published label does not certify those papers as current implementation specifications.
