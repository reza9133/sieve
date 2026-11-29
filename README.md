# Sieve

**Sieve is a standalone GenLayer Intelligent Contract for sealed-bid reverse auctions with validator-screened compliance.** A funder escrows a budget and commits a requirements document by SHA-256. Bidders post a bond and a sealed commitment to their price and proposal. After the bidding window closes they reveal; the contract recomputes every commitment. GenLayer validators then independently fetch the committed requirements and the committed proposal and classify each mandatory requirement. Deterministic code, never model prose, decides eligibility and awards the tender to the lowest-priced compliant bid.

It is a reusable primitive, not a procurement system, a legal service, or a claim that an AI can certify that a bidder will perform.

## Why GenLayer?

A deterministic contract can enforce commitments, deadlines and payouts, but it cannot read two documents and decide whether a free-text proposal really offers a 5-year warranty. A single off-chain screener could quietly exclude the cheapest bidder. Sieve asks several validators to fetch the same hash-committed bytes and independently produce a **bounded** classification, and the Equivalence Principle only lets a result stand when validators reproduce the same decisive findings. Free-form rationale is stored but never compared and never authorizes anything.

## Lifecycle

```text
funder deposits credit, then opens a tender (budget escrowed from credit)
  -> bidding window (until commit_by)
bidder deposits credit, commits a sealed bid (bond locked)       [withdrawable or amendable until commit_by]
  -> reveal window (commit_by .. reveal_by)
bidder reveals price + proposal URL + proposal hash + salt       [commitment recomputed on-chain]
  -> screening window (reveal_by .. review_by, 3 days)
funder or the bid's own bidder requests screening of a bid
  -> compliant | noncompliant | disqualified | still open (inconclusive / retryable)
anyone finalizes (all bids screened, or review_by reached)
  -> lowest compliant price wins, earliest slot (first sealed bid placed) breaks ties
everyone withdraws their own credit with withdraw_credit()
```

A tender with no bids can be cancelled by its funder. A tender with at least one sealed bid cannot be cancelled.

## What v0.2.0 adds (milestone, carried into v0.4.0)

v0.2.0 is the first milestone after the accepted v0.1.0. The lifecycle above is unchanged; these are the new capabilities. [docs/MILESTONE.md](docs/MILESTONE.md) lists every change and how each is verified, and [CHANGELOG.md](CHANGELOG.md) is the short version.

| Capability | What it gives you |
| --- | --- |
| Tender index: `get_tender_count`, `list_tenders(offset, limit)` | Every tender is enumerable on chain, newest first, 20 per page. v0.1.0 had no way to find a tender without its funder and id. |
| Standing counters: `get_standing(address)` | The contract counts, per address, tenders opened/awarded/cancelled, sealed bids received, bids never revealed, bonds collected, bids won and bonds forfeited. The crowd-out limit below becomes measurable instead of anecdotal. |
| One-call read: `get_tender_bundle(funder, id)` | Tender, every bid and the ranking in one read, replacing `3 + bid_count` reads. Matters on a rate-limited RPC. |
| `amend_bid(funder, id, commitment)` | Replace a still-sealed commitment before `commit_by` (up to 3 times) to repair a mistyped URL or hash without losing the slot or the bond. |
| Hash-bound prompt fences | The two quoted documents are fenced by a tag derived from both document hashes, which a document cannot contain, and invisible and bidirectional control characters are removed from quoted text. |
| Single-pass finalization | Bids are loaded once instead of three times. |

## Money flow

All settlement is internal bookkeeping on a pull-payment ledger. `finalize_tender` emits **no** transfers, so there is no partial-failure state across recipients; every party later withdraws only their own credit in a single transfer.

| Event | Effect |
| --- | --- |
| Winner determined | Winner is credited their sealed price; funder is credited `budget - price` |
| No compliant bid | Funder is credited the whole budget |
| Bond, bid revealed and screened or left unscreened | Refunded to the bidder |
| Bond, bid never revealed | Forfeited to the funder |
| Bond, proposal whose committed bytes cannot be reproduced | Forfeited to the funder |
| Bond, withdrawn before the commit deadline | Refunded to the bidder |

The liability invariant is `total_credits + total_locked_budgets + total_locked_bonds = every wei ever deposited and not yet withdrawn`. `get_accounting()` exposes it together with the contract balance.

Sieve pays the winner their price at award. It does not verify delivery. Anyone who needs delivery assurance must layer it on top.

## Screening rules

- Documents are fetched over HTTPS with exact byte hashes, a 30,000 byte limit and strict UTF-8.
- The model answers `met`, `not_met` or `unclear` for each of 1 to 8 numbered requirements, plus `reviewer_instruction_attempt` (`yes`/`no`/`unclear`) and an overall confidence.
- Below confidence 80 nothing is decisive. A bid is **compliant** only if every requirement is `met`, there is no instruction attempt, and confidence is at least 80. It is **noncompliant** if any requirement is `not_met` or the proposal tries to instruct the reviewer.
- Validators agree on a noncompliant result only if they report the same set of definitively failed requirements and the same instruction-attempt flag. Prose and exact confidence are ignored.
- The first decisive consensus verdict for a bid is final. Re-rolling cannot flip it.
- Quoted data is fenced by delimiters that the contract neutralizes inside the data, and the prompt tells the model to treat everything inside as untrusted. Since v0.2.0 the fences carry a tag derived from both document hashes (`sieve-fence-v2`), so neither document can print a real delimiter, and zero-width, bidirectional and control characters are stripped from quoted text before it reaches the model.
- Failure on the **funder's** document (unreachable, refused, hash mismatch, wrong encoding) is only ever a retryable, non-authorizing failure; it can never disqualify or penalize a bidder and does not consume the bid's screening budget. Failure on a **bidder's** committed proposal bytes (hash mismatch, empty, oversized, not UTF-8) is final disqualification with bond forfeiture. Any problem reaching the proposal (any non-2xx status, redirect, network error) is retryable.
- A funder who keeps its own requirements document unreachable can delay finalization until `review_by` (3 days), never longer, and without penalizing any bidder.
- Each bid has at most 8 screening calls and 3 semantic assessments, with a cooldown that doubles from 60 seconds to one hour. A bid that exhausts its budget, or is unscreened at `review_by`, is excluded and its bond refunded.

## Security boundaries and known limits

- SHA-256 proves byte identity, not truth or authorship. URL admission cannot pin DNS or prohibit every redirect.
- Semantic judgment is probabilistic. A wrong decisive verdict is final for that bid; bidders should write unambiguous proposals and funders unambiguous requirements.
- Sealed bids hide the price until reveal. The commitment binds funder, tender, bidder, price, URL, proposal hash and a salt of at least 16 characters, so it cannot be copied, replayed or boundary-shifted. A bidder who never reveals forfeits the bond.
- The funder collects forfeited bonds, so a funder can fill bid slots with their own throwaway accounts at the cost of nothing but time. Slots are capped at 16 and a funder cannot bid on their own tender, but a determined funder can still crowd out honest bidders. Since v0.2.0 the footprint is on chain (`get_standing`: sealed bids received, never revealed, bonds collected) and shown on every tender page, so bidders can pick tenders by an auditable record. That makes the pattern visible; it does not prevent it, and a high share of unrevealed bids can also have innocent causes.
- A bidder can hold slots and bonds only for the length of the windows. Withdrawing before `commit_by` frees the bond but not the slot (and `amend_bid` keeps both), so slot-holding costs nothing beyond gas either way. A proposal that stays unreachable is excluded, not forfeited, so a throwaway bidder can occupy a slot for free until `review_by`.
- `withdraw_credit` emits one value transfer. The contract cannot confirm downstream credit; compare the finalized parent transaction with the child receipt and the recipient balance. See the official [GenLayer value-transfer documentation](https://docs.genlayer.com/developers/intelligent-contracts/features/value-transfers).
- The contract certifies nothing about legal validity, identity or ability to perform.

## Build and verification

Use the pinned Python and GenLayer tooling:

```bash
python -m pip install -r requirements.txt
python -m pytest tests/direct -q
python scripts/preflight.py                 # source rules, genvm-lint, SDK validation + ABI on runner v0.6.0-rc16, all tests
python scripts/preflight.py --write-schema  # also writes artifacts/sieve.abi.json
```

Sieve v0.4.0 targets **Studio v0.123 (Consensus v0.6) and GenVM v0.4**: contract header `# v0.4.0`, dependency `py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0`, runner `v0.6.0-rc16` (`genlayer-py==0.19.0`, `genlayer-test==0.30.0`, `genvm-linter==0.11.0`). Consensus v0.6 charges a transaction fee on every deploy and write, so the live runner and the frontend attach `fees` to each transaction and every test account keeps a native GEN buffer for them. `scripts/abi_schema.py` validates the SDK and generates the ABI against the pinned runner, because `genvm-lint validate` / `schema` cannot load GenVM v0.4 runners.

The Direct Mode suite (313 tests) covers normal lifecycles, every input-validation path, exact deadline boundaries, commit/reveal attacks, slot and review griefing, prompt-injection and delimiter forging (including hidden characters and forged fences), evidence faults on both sides, validator equivalence in both directions, the v0.2.0 index, bundle, standing and amendment paths, and a phase-aware seeded stateful fuzzer that checks value conservation and the standing counters after calls and fails if it ever stops reaching reveal, screening or finalization. `tests/direct/test_live_runner_rehearsal.py` runs the whole live-test scenario offline against the real contract, so the runner itself is tested before it spends an hour on the network.

## Live end-to-end test on Studionet

`scripts/live_e2e.py` drives one complete tender through the real network with real validators and a real LLM and writes a Markdown and JSON report to `reports/`. It runs well in a GitHub Codespace (the repository includes a dev container that installs the pinned tooling). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the exact steps.

```bash
scripts/run_live_e2e.sh --deploy                     # Codespace: gate, deploy v0.4.0, live run, commit the report
python scripts/live_e2e.py --address 0xYourV040 --check-only   # fast tooling/fixture/read-API check
python scripts/live_e2e.py --address 0xYourV040                # full run, roughly 60 minutes
```

The run also checks the on-chain index, the bundle against the individual reads, sealed-bid amendment (a deliberately mistyped commitment that is repaired live), a proposal that prints forged prompt fences, and every address's standing counters as exact deltas. A manual GitHub Actions workflow (`live-e2e.yml`) can run the same thing and attach the report as an artifact.

## Frontend

`frontend/` is a Vite + React app for Sieve on Studionet (multi-page, light/dim/dark themes, EIP-6963 wallet connection). It needs Node 22 (`frontend/.nvmrc`).

```bash
cd frontend
npm ci
npm run dev        # http://localhost:5173
npm run typecheck && npm run lint && npm test
npm run build      # production build into frontend/dist
```

`VITE_SIEVE_ADDRESS` overrides the contract address (see `frontend/.env.example`). The site works against v0.1.0, v0.2.0 and 0.4.x contracts (it reads `get_info().features`) and sends Consensus v0.6 `fees` with every write. Add `?sample=1` to any URL for read-only sample data, and see `/demo` for the recorded walkthrough (`npm run demo:record` re-records it). Details and assumptions are in [frontend/NOTES.md](frontend/NOTES.md); hosting steps are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Deployment status

Sieve v0.4.0 (source SHA-256 `6aae99957064d65b194b1637de722229148558183d549fe8ecbaf5eef7dae867`) is deployed on GenLayer Studionet (Studio v0.123) at `0x7E3578f89569956dD839d8b94cc1C7Cc7343b606` ([explorer](https://explorer-studio.genlayer.com/address/0x7E3578f89569956dD839d8b94cc1C7Cc7343b606)). The live end-to-end run against it passed 109 of 109 checks: [reports/live-e2e-20261129T173106Z.md](reports/live-e2e-20261129T173106Z.md). The frontend points at this address by default (`DEFAULT_SIEVE_ADDRESS` in `frontend/src/lib/constants.ts`). The deployment records are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

The earlier v0.1.0 deployment (`0x96e10D188e503d3a3Ac0002966480F4bd921e81a`, source SHA-256 `f7fad4c45626ed74dff33bc5256905acbdb1b5c9ec414b415dafe3371986a036`) was made on the previous Studionet runtime. It is kept only as a historical record and the site no longer uses it.
