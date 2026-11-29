# Deployment and live verification (Studionet)

Sieve targets GenLayer **Studionet**. This repository was written and tested against a local stand-in for the GenLayer SDK; the first run in a Codespace is the first contact with the real toolchain and the real network. Treat the steps below as the actual verification.

## 1. Prepare a Codespace

1. Push this repository to GitHub and open it in a Codespace (the dev container installs Python 3.12 and `requirements.txt`).
2. Run the full offline gate:

   ```bash
   python scripts/preflight.py --write-schema
   ```

   It checks source rules and the pinned dependencies, runs `genvm-lint lint`, validates the SDK and writes `artifacts/sieve.abi.json` against the GenVM v0.4 runner `v0.6.0-rc16` (through `scripts/abi_schema.py`), and runs every Direct Mode test. Fix any failure before deploying; do not skip it.

## 2. Deploy

Studionet runs **Studio v0.123 (Consensus v0.6)** and **GenVM v0.4**. It rejects a legacy `# v0.2.0` header or an old runner hash with `invalid_contract malformed_runner`, and it rejects deploys and writes sent without `fees`. `contracts/sieve.py` v0.4.0 pins `py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0` (runner `v0.6.0-rc16`) and `scripts/live_e2e.py` attaches Consensus v0.6 fees to every transaction. Each test account needs native GEN for those fees: the runner asks for 1 GEN on top of each budget or bond, including the `stranger` account, and verifies withdrawals net of the fee.

Deploy `contracts/sieve.py` to Studionet with the GenLayer CLI or Studio (select the Studionet network), with no constructor arguments. Record the address.

```bash
python scripts/live_e2e.py --deploy        # optional: deploys through the runner
```

## 3. Run the live end-to-end test

In a Codespace the shortest path is one command. It runs the offline gate, deploys v0.4.0, runs the live scenario and commits and pushes the report. Commit and push your work first: the runner checks that the fixtures are served byte-for-byte from the pushed commit.

```bash
scripts/run_live_e2e.sh --deploy
# or, against a contract you already deployed:
scripts/run_live_e2e.sh --address 0xYourV040
```

The same flags and steps, one at a time:

The runner uses throwaway accounts, one funder and six bidders, and prints the accounts it needs funded before it proceeds.

```bash
python scripts/live_e2e.py --address 0xYourV040 --check-only   # tooling, fixtures and the v0.4.0 read API
python scripts/live_e2e.py --address 0xYourV040                # full run, about 60 minutes
```

Useful flags: `--fixture-base-url` (where `fixtures/live/` is publicly served, for example the raw GitHub URL of a public repository), `--commit-seconds`, `--reveal-seconds`, `--wait-seconds`, `--rpc-url`, `--resume`. State is kept in `.live/`, so an interrupted run resumes with `--resume`, but only while its commit and reveal windows are still open; after a long interruption start a fresh run (the funded test accounts are reused). Defaults are `--commit-seconds 1500` (alpha also amends its bid inside this window) and `--reveal-seconds 720` because every Studionet transaction takes roughly 40 seconds to finalize.

The fixtures must be reachable over public HTTPS with byte-exact content; `.gitattributes` disables line-ending conversion for them.

## 4. Read the report

Reports are written to `reports/live-e2e-<timestamp>.md` and `.json`. Since the v0.2.0 milestone the run also covers `amend_bid`, the tender index, the bundle read and the standing counters (section `6b`), and `delta`'s proposal prints forged prompt fences. Expected outcomes: `alpha` (which first seals a mistyped commitment and repairs it with `amend_bid`) and `bravo` compliant, `charlie` noncompliant (third requirement), `delta` noncompliant with a reviewer-instruction attempt, `foxtrot` disqualified (`proposal:hash_mismatch`), `echo` never revealed (bond forfeited), `bravo` winning at its sealed price. Real LLM output is probabilistic: a `FAIL` on a semantic check is a finding to inspect, not automatically a contract bug.

## 5. Point the frontend at v0.4.0

The v0.4.0 address `0x7E3578f89569956dD839d8b94cc1C7Cc7343b606` is already set as `DEFAULT_SIEVE_ADDRESS` in `frontend/src/lib/constants.ts`. After any future redeployment, change it there (or set `VITE_SIEVE_ADDRESS` on the host), rebuild, and publish. A `VITE_SIEVE_ADDRESS` set on the host overrides the default, so remove or update a stale one. The site detects what a contract can do from `get_info().features` and says so on the home page if it points at a contract without the v0.2.0 features.

To re-record the demo video after any UI change: `npm run build && CHROME_PATH=/path/to/chrome npm run demo:record && npm run build` in `frontend/` (needs `ffmpeg`).

## 6. Host the frontend (Cloudflare)

The app uses client-side routes, so the host must serve `index.html` for unknown paths.

| Setting | Value |
| --- | --- |
| Root directory | `frontend` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Environment variable | `NODE_VERSION=22` (or rely on `frontend/.nvmrc`) |
| Optional | `VITE_SIEVE_ADDRESS` (leave unset to use the default v0.4.0 address), `VITE_RPC_URL` (see `frontend/.env.example`) |

On Cloudflare Pages, a project with no `404.html` already falls back to `index.html`. With Workers static assets, set `not_found_handling` to `single-page-application`. After the final domain is known, replace the relative social-image URLs in `frontend/index.html` with absolute ones.

## Known unverified assumptions

- `sim_fundAccount` funding may not exist on your Studionet endpoint; fund the printed addresses manually if the runner says so.
- Receipt field names in `genlayer-py` are parsed defensively and may need adjustment.
- The Consensus v0.6 fee estimate (`estimate_transaction_fees_for_write` / `estimate_transaction_fees`) is the one `genlayer-py==0.19.0` provides; if Studionet changes its fee policy, the net-fee bound of 0.01 GEN in the withdrawal check (`MAX_NET_FEE` in `scripts/live_e2e.py`) may need adjusting.
- `genvm-lint validate` and `schema` (genvm-linter 0.11.0) cannot unpack the `.zip` runners of GenVM v0.4; `scripts/abi_schema.py` replaces them.
- The contract assumes transaction time is available through `datetime.now()` in consensus.

## Deployment record, v0.4.0


| Field | Value |
| --- | --- |
| Version | 0.4.0 |
| Address | [`0x7E3578f89569956dD839d8b94cc1C7Cc7343b606`](https://explorer-studio.genlayer.com/address/0x7E3578f89569956dD839d8b94cc1C7Cc7343b606) |
| Source SHA-256 | `6aae99957064d65b194b1637de722229148558183d549fe8ecbaf5eef7dae867` |
| Live report | [`reports/live-e2e-20261129T173106Z.md`](../reports/live-e2e-20261129T173106Z.md) (109/109 checks passed) |

## Deployment record, v0.1.0

| Field | Value |
| --- | --- |
| Version | 0.1.0 |
| Address | [`0x96e10D188e503d3a3Ac0002966480F4bd921e81a`](https://explorer-studio.genlayer.com/address/0x96e10D188e503d3a3Ac0002966480F4bd921e81a) |
| Deploy transaction | Verified on-chain via Studio / Genesis |
| Source SHA-256 | `f7fad4c45626ed74dff33bc5256905acbdb1b5c9ec414b415dafe3371986a036` |
| Live report | [`reports/live-e2e-20261021T135120Z.md`](../reports/live-e2e-20261021T135120Z.md) (78/78 checks passed) |
