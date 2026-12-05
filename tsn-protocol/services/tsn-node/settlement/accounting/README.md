# Complete private credit epoch reconstruction

This package reads the TCAP reserve and current epoch, reconstructs accepted credit transactions in order and opens the restricted credit journal to build the complete aggregate witness. It reads either the 201-byte reserve or the 265-byte reserve with a validated native-exit backing record. The reserve prefix, 136-byte epoch layout, PDA derivation, digest domains, credit instruction/account layout and native transaction checks are preserved. Missing, duplicate, inconsistent or opening-mismatched transcripts retain their existing failures.

`valid_tcap_reserve_layout` takes decoded account bytes and returns whether the discriminator, length and backing record are valid. The funding, credit, debit and epoch readers call it after checking account ownership. It rejects a malformed extension, absent reconciliation hash, native backing above its aggregate category or native pending plus epoch payout carry above u64.

`build_epoch_witness` requires the complete 2–64-credit group and produces the padded amount, blinding and nullifier arrays. Node binds the gross credit total in the proof and authorization even when payouts exhausted the epoch's pending backing. TCAP deducts the payout carry when closing the epoch. `PrivateCreditWait` remains the public bounded-delay exception; its constructor implementation lives in a dedicated module and initializes the same `Exception` base.

Offline cases exercise credit preflight with both layouts and reject corrupt backing records. The epoch case reads a complete group from a reserve with a payout carry and zero pending liabilities.

Import `read_epoch`, `build_epoch_witness`, `epoch_credits` and `PrivateCreditWait` from their named implementation modules. `private_credit_coordination.py` preserves their original import surface. Async RPC and native message parsing are explicit caller dependencies; amount openings and Poseidon come from the corresponding packages. No server, shared globals loader or service lifecycle is imported.
