# Sieve, Milestone 1: v0.2.0 (now on v0.4.0 for Studio v0.123)

> **Platform update.** Studionet now runs Studio v0.123 (Consensus v0.6) and GenVM v0.4. The repository was upgraded to **v0.4.0**: header `# v0.4.0`, dependency `py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0`, runner `v0.6.0-rc16`, Consensus v0.6 transaction fees in the live runner and the frontend. Every milestone feature below, and every public method signature, is unchanged (the ABI is byte-identical). v0.4.0 is deployed on Studionet at `0x7E3578f89569956dD839d8b94cc1C7Cc7343b606` and its live report passes 109 of 109 checks (`reports/live-e2e-20261129T173106Z.md`).

**One line:** v0.2.0 turns Sieve from a contract you can only use if you already know a funder's address into one you can browse, audit and trust a little more, with a hardened screening prompt, a repair path for mistyped bids, a one-call read, a much stronger test suite, and a recorded demo.

Everything below can be checked in this repository. Items that need the live network are marked **to run**, with the command.

## What changed since the accepted v0.1.0

| Milestone criterion | Change | How to see it |
| --- | --- | --- |
| New contract functionality | Enumerable tender index (`get_tender_count`, `list_tenders`) | `contracts/sieve.py`, `tests/direct/test_v020.py` (index tests), Explore page |
| New contract functionality | Per-address standing counters (`get_standing`) | same, plus the "Funder track record" card on every tender page |
| New contract functionality | `amend_bid`: repair a sealed commitment without losing slot or bond | `test_v020.py` (amend tests), Bid page "Amend your bid" |
| Security improvement | Prompt fences bound to the document hashes (`sieve-fence-v2`) so a document cannot forge a delimiter | `_fence_tag`, `test_adversarial.py`, `test_v020.py` (fence tests), Tools page "Prompt fence tag" |
| Security improvement | Invisible, bidirectional and control characters stripped from quoted text | `_sanitize`, `test_v020.py` (hidden-character tests) |
| Security improvement | The crowd-out limit from the README is now measurable on chain | `test_v020.py::test_a_funder_filling_slots_with_throwaways_is_visible_in_its_standing` |
| Architecture / performance | `get_tender_bundle`: tender page in 1 read instead of `3 + bid_count` (up to 19) | `test_bundle_equals_the_individual_reads_at_every_stage`, `frontend/src/tests/client-v2.test.ts` |
| Architecture / performance | `finalize_tender` loads bids once instead of three times; shared view builders | `contracts/sieve.py` |
| New deployment | v0.4.0 deployment on Studionet (Studio v0.123) | Done: `0x7E3578f89569956dD839d8b94cc1C7Cc7343b606`, recorded in `docs/DEPLOYMENT.md` |
| Real verification | Live end-to-end report for v0.4.0 | Done: 109 of 109 checks passed, `reports/live-e2e-20261129T173106Z.md` |
| Frontend | Index, track records, amend flow, bundle reads with v0.1.0 fallback, sample data, demo page | `frontend/`, 164 tests |
| Demo | Captioned 2 minute walkthrough recorded from the real site | `/demo`, `frontend/public/demo/` |

Not a resubmission: nothing in the v0.1.0 lifecycle, money flow or screening rules changed. Existing tenders behave exactly as before; the only rule that was reworded is the tie-break ("earliest slot"), which is the same ordering v0.1.0 already applied.

## New contract API

| Function | Kind | Notes |
| --- | --- | --- |
| `get_tender_count()` | view | Total tenders ever opened |
| `list_tenders(offset, limit)` | view | Newest first; `limit` capped at 20; returns `total`, `offset`, `entries`, `has_more` |
| `get_standing(address)` | view | 20 counters, all zero for an unseen address |
| `get_tender_bundle(funder, id)` | view | `{tender, bids, ranking}`; equals `get_tender` + `get_bid`s + `get_ranking` (tested) |
| `amend_bid(funder, id, commitment)` | write | Only the sealed bidder, only before `commit_by`, at most 3 times, never the same commitment, slot and bond untouched |
| `get_info()` | view | Adds `features`, `max_amendments_per_bid`, `max_list_page` so clients can detect capabilities |

## Why these changes

- **Discoverability.** v0.1.0 had no way to list tenders; a tender existed only under its funder and id.
- **A documented weakness, made visible.** The README says a funder can crowd out honest bidders with throwaway accounts and keep the forfeited bonds. The contract cannot stop that without changing the economics, but it can count it. `get_standing` exposes sealed bids received, never revealed and bonds collected per funder, and the site flags a funder when most sealed bids were never revealed. The wording is deliberately a signal, not an accusation: honest bidders miss reveal windows too.
- **A footgun.** One mistyped character in a URL or hash meant forfeiting the bond or giving up the slot. `amend_bid` removes it. A rival can paste a victim's commitment into their own bid, but the commitment binds the bidder address, so it cannot be revealed by anyone else (tested).
- **Prompt injection.** Fences are now unforgeable by construction: the tag depends on the proposal's own SHA-256, which the proposal cannot contain. The live `delta` fixture now prints forged `END_`/`BEGIN_` fences and a zero-width character on top of its reviewer instruction.
- **RPC budget.** Studionet rate limits make `3 + N` reads per page costly; the bundle is one read.

## Verification

| Layer | Result | Command |
| --- | --- | --- |
| Source rules, `genvm-lint lint`, SDK validation + ABI schema on runner `v0.6.0-rc16` | PASS | `python scripts/preflight.py --write-schema` |
| Direct Mode tests | 313 passed, 0 skipped | included in preflight |
| Live runner rehearsal (offline, real contract) | 107 checks pass | `tests/direct/test_live_runner_rehearsal.py` |
| Frontend: typecheck, lint, tests, build | PASS, 164 tests | `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` |
| Mutation checks | every injected bug was caught | see below |
| Live end-to-end on Studionet | PASS, 109 of 109 checks | `reports/live-e2e-20261129T173106Z.md` |

**Mutation checks.** To make sure the new tests are not decorative, bugs were injected one at a time into the contract and the frontend and the suite was required to fail: fence tag constant, sanitizer disabled, amend limit and deadline off by one, winner counter dropped, forfeited total dropped, index order reversed, page cap removed, bundle ranking dropped, refund not credited, a wei leaked on amend, amend not storing the commitment, unrevealed counter dropped (contract); crowd-out threshold, bundle fast path, amend limit, sample counters, fence length (frontend). All were killed.

**A weakness found in the old tests.** The seeded fuzzer shipped with v0.1.0 succeeded at `commit` four times across its 12 seeds and never reached `reveal` or `review`, so its value-conservation check mostly ran on near-empty states. It is rebuilt: pre-funded bidders, a clock that walks every phase, weighted actions per phase, wrong-salt reveals and rival screening mixed in, and a guard test that fails if any state-changing path succeeds fewer than 5 times across the seeds.

## Running the live end-to-end test

In a GitHub Codespace on this repository (commit and push first):

```bash
scripts/run_live_e2e.sh --deploy
```

It runs the offline gate, deploys `contracts/sieve.py`, drives one full tender with six throwaway bidders and real validators, and commits `reports/live-e2e-<timestamp>.md` and `.json`. The v0.4.0 run is recorded in `reports/live-e2e-20261129T173106Z.md` (109 of 109 checks passed). What the run checks beyond v0.1.0 (it also carries Consensus v0.6 fees on every transaction and verifies withdrawals net of the fee): the feature gate, the tender appearing in the index, `amend_bid` (alpha seals a mistyped commitment and repairs it, strangers and late calls are rejected, the superseded commitment cannot be revealed), the bundle equal to the individual reads, never-revealed prices staying hidden, and every account's standing counters as exact deltas. The same flow is available as a manual GitHub Actions workflow.

## Frontend and demo

- `/explore`: the on-chain tender index (filters, search, paging). `/tender/...`: one-read tender page, funder track record, "Amended" badges. `/tender/.../bid?mode=amend`: the amend flow. `/tools`: track-record lookup and prompt fence tag calculator. `/contract`: version and feature list.
- The site detects what a contract supports from `get_info().features` and falls back to v0.1.0 reads, so it works with the old and the new deployment, and says which version it is talking to.
- `?sample=1` gives read-only sample data (clearly bannered, never used for writes) so anyone can click through every state without a wallet. `/demo` plays the recorded walkthrough: 2:09, captioned (WebVTT), 14 chapters, recorded from the built site on sample data with a stub wallet that refuses to sign. `npm run demo:record` regenerates it.

## Honest limits

- The live report is one run against real validators and a real LLM, which is probabilistic: another run can differ on a semantic check, and the report states what was observed.
- Standing counters are counters, not a reputation score. A high unrevealed share is a reason to read a funder's tenders, not proof of intent.
- Hash-bound fences stop a document from forging a delimiter. They do not stop a model from being persuaded by text inside its fence; that remains probabilistic and is why only bounded findings count.
- The demo video is a scripted recording on sample data, not a recording of live transactions.
