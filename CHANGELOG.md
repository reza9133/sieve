# Changelog

## 0.4.0 (GenVM v0.4 / Studio v0.123 compatibility)

Contract source SHA-256 `6aae99957064d65b194b1637de722229148558183d549fe8ecbaf5eef7dae867`.

Studionet now runs Studio v0.123 (Consensus v0.6) and GenVM v0.4 (runner `v0.6.0-rc16`). It rejects the old `# v0.2.0` header and runner hash with `invalid_contract malformed_runner`, and rejects deploys and writes that carry no `fees`. This release is a platform port: every public method, argument, return shape and state transition of 0.2.0 is unchanged, and `artifacts/sieve.abi.json` is byte-identical.

### Contract
- Header `# v0.4.0`, dependency `py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0`, `VERSION = "0.4.0"`.
- SDK v0.4 conventions: `import genlayer as gl`, `gl.contract.Contract`, `gl.storage.allow`, `gl.storage.TreeMap`, and `gl.vm.run_nondet` (v0.4 has no `run_nondet_unsafe`).

### Tooling, CI and release gate
- `requirements.txt` pins `genlayer-py==0.19.0`, `genlayer-test==0.30.0`, `genvm-linter==0.11.0` and `pytest>=8.3.0`. `GENVM_VERSION` is `v0.6.0-rc16` in `preflight.py`, both workflows and `run_live_e2e.sh`.
- `preflight.py` lints with `genvm-lint lint` and validates the SDK / generates the ABI against the `v0.6.0-rc16` runner through the new `scripts/abi_schema.py` (genvm-linter 0.11.0 cannot unpack the `.zip` runners of GenVM v0.4, so its own `validate` / `schema` cannot be used). Pinned versions are checked, and `, N warnings` in the pytest summary is tolerated.
- `run_live_e2e.sh` commits reports with `git add -f` because `reports/*.json` is git-ignored.

### Live end-to-end runner
- `deploy` and `write` attach Consensus v0.6 `fees` (`estimate_transaction_fees()` for deploys; `estimate_transaction_fees_for_write()` for writes, falling back to `estimate_transaction_fees()` when the simulation fails). A deployment that finishes with an error is fatal.
- Every test account (funder, bidders, `stranger`) holds a 1 GEN fee buffer. Withdrawals are verified net of the transaction fee (`gained == credit - net_fee`, `0 <= net_fee <= 0.01 GEN`) and `withdraw_credit` must succeed.
- RPC pacing is at least 1.5 s per request, and rate limits and gateway errors are retried. The version gate expects `0.4.x` with every required feature.

### Tests
- Direct Mode runs on runner `v0.6.0-rc16`. `conftest.py` funds the twelve `sieve-extra-*` accounts (genlayer-test 0.30.0 charges fees) and delivers mocked LLM answers as text, as GenVM v0.4 does on the network.
- New `tests/direct/test_genlayer_chain.py` covers fee attachment, the estimate fallback, failed-deploy detection, retry on rate limits and the funding buffers; the rehearsal checks withdrawals net of fees.

### Frontend
- `genlayer-js` `^2.1.0`. Every write estimates fees (`estimateTransactionFees({ executionBudgetPerRound: 0.1 GEN })`; `withdraw_credit` uses `estimateTransactionFeesForWrite` so `messageAllocations` are included) and passes `fees`; no `gas` override is sent.
- The site accepts any `0.4.x` contract (features are still detected through `get_info().features`).

## 0.2.0 (milestone 1)

Contract source SHA-256 `462a28176b677656849e0e2d09896be0d7cacf3e99a225be138858a910ba77fe`.

### Contract
- **Tender index.** `get_tender_count()` and `list_tenders(offset, limit)` enumerate every tender, newest first, at most 20 per page.
- **Standing counters.** `get_standing(address)` returns, per address, tenders opened/awarded/unawarded/cancelled, sealed bids received, bids never revealed, disqualified bids, bonds collected, and as a bidder: sealed, revealed, compliant, won, noncompliant, disqualified, never revealed, unscreened, awarded wei and bonds forfeited.
- **`amend_bid(funder, id, commitment)`.** Replace a still-sealed commitment before `commit_by`, up to 3 times. Slot, bond and tie-break position are kept.
- **`get_tender_bundle(funder, id)`.** Tender, every bid and the ranking in one read. `get_tender`, `get_bid` and `get_ranking` now share the same view builders, so the bundle cannot drift from them.
- **Hash-bound prompt fences.** The requirements and proposal blocks are fenced with a tag derived from both document hashes; invisible and bidirectional control characters are removed from quoted text.
- **Single-pass `finalize_tender`.** Bids are loaded once, not three times.
- `get_info()` adds `features`, `max_amendments_per_bid` and `max_list_page`. `Bid` adds `amendments`.
- Tie-break wording is now "earliest slot": the first sealed bid placed wins a price tie, and amending never changes the slot.

### Tests
- Direct Mode: 254 to 304 tests. New `test_v020.py` (44), phase-aware fuzzer with a coverage guard, and `test_live_runner_rehearsal.py` that runs the whole live scenario offline against the real contract.
- The seeded fuzzer in 0.1.0 reached `commit` only 4 times in 12 seeds and never reached `reveal` or `review`. It now walks the clock through every phase and fails if any state-changing path stops succeeding.
- Frontend: 103 to 158 tests.

### Live runner
- `scripts/live_e2e.py` gains the v0.2.0 feature gate, a live `amend_bid` repair, index/bundle/standing checks, forged-fence and hidden-character fixture content, and a `--check-only` read-API probe.
- `scripts/run_live_e2e.sh` (Codespaces) and `.github/workflows/live-e2e.yml` (manual) run the gate, deploy, run live and publish the report.

### Frontend
- On-chain tender index with filters and paging, funder and bidder track records with an unrevealed-share meter, an Amend flow on the bid page, a bundle-based tender page with a v0.1.0 fallback, tools for track-record lookup and the prompt fence tag, a contract page that lists features.
- `?sample=1` read-only sample data, a recorded and captioned demo video with chapters on `/demo`, and `npm run demo:record` to regenerate it.

## 0.1.0

Initial accepted version. Sealed-bid reverse auction with validator-screened compliance on GenLayer Studionet; live report 78/78 checks.
