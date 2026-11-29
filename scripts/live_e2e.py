#!/usr/bin/env python3
"""End-to-end live test of Sieve on GenLayer Studionet, with a written report.

Run it from a GitHub Codespace (or any machine with internet access):

    python scripts/live_e2e.py --deploy              # deploy v0.4.0 and run everything
    python scripts/live_e2e.py --address 0xYourV040  # or run against a deployed contract

It drives one complete tender through the real network with real validators and a real
LLM: sealed commitments, reveals, validator screening of five bids (one compliant and
cheapest, one non-compliant, one prompt-injection attempt, one whose hosted bytes do not
match its commitment), a bidder who never reveals, finalization, and native-GEN
withdrawals. Everything it asserts is read back from the contract, not inferred from
transaction receipts. A Markdown and JSON report is written to ./reports/.

Studio v0.123 (Consensus v0.6) charges every deploy and write a transaction fee, so each one
carries an explicit ``fees`` object, and every test account holds a 1 GEN fee buffer on top of its
budget or bond. A withdrawing caller pays that fee from its own native balance, so the
withdrawal check is ``gained == credit - net_fee``.

The v0.2.0 milestone adds live checks for the on-chain tender index, the one-call tender bundle, the
per-address standing counters, sealed-bid amendment (alpha seals a mistyped commitment and
repairs it with amend_bid), and a proposal that prints forged prompt fences.

The fixture documents under fixtures/live/ must be reachable over public HTTPS because
the validators fetch them. The script derives commit-pinned raw.githubusercontent.com
URLs from the current git checkout, verifies that each one serves exactly the local
bytes, and refuses to start otherwise.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import platform
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.sieve_tools import commitment as make_commitment  # noqa: E402
from scripts.sieve_tools import new_salt, sha256_hex  # noqa: E402

CONTRACT_PATH = ROOT / "contracts" / "sieve.py"
FIXTURE_DIR = ROOT / "fixtures" / "live"
REPORT_DIR = ROOT / "reports"
STATE_DIR = ROOT / ".live"
EXPLORER_TX = "https://explorer-studio.genlayer.com/tx/"
EXPLORER_ADDRESS = "https://explorer-studio.genlayer.com/address/"
DEFAULT_RPC = "https://studio.genlayer.com/api"
GEN = 10**18

BUDGET = 3_000_000_000_000_000          # 0.003 GEN
BOND = 300_000_000_000_000              # 0.0003 GEN
PRICES = {
    "alpha": 2_000_000_000_000_000,
    "bravo": 1_500_000_000_000_000,
    "charlie": 800_000_000_000_000,
    "delta": 100_000_000_000_000,
    "echo": 1_000_000_000_000_000,
    "foxtrot": 700_000_000_000_000,
}
BIDDERS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]
REVEALERS = ["alpha", "bravo", "charlie", "delta", "foxtrot"]  # echo never reveals
EXPECTED_STATUS = {
    "alpha": "compliant",
    "bravo": "compliant",
    "charlie": "noncompliant",
    "delta": "noncompliant",
    "foxtrot": "disqualified",
}
REQUIRED_FEATURES = ["tender_index", "standing", "tender_bundle", "amend_bid", "hash_bound_fences"]
MIN_RPC_GAP_SECONDS = 1.5  # Studionet allows 60 requests per minute per IP; stay well below it
FEE_BUFFER = GEN  # v0.6 transaction fees are paid from native GEN; every test account keeps 1 GEN
MAX_NET_FEE = 10**16  # a settled call may cost at most 0.01 GEN net of the unused-fee refund
BALANCE_SETTLE_SECONDS = 8  # poll interval while a balance settles after a withdrawal
MAX_ATTEMPTS = 4  # transient RPC failures (rate limit, bad gateway, timeout) are retried


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(message: str) -> None:
    print(f"[{dt.datetime.now().strftime('%H:%M:%S')}] {message}", flush=True)


# ---------------------------------------------------------------------------- results


@dataclass
class TxRecord:
    label: str
    account: str
    function: str
    tx_hash: str = ""
    status: str = ""
    result: str = ""
    seconds: float = 0.0
    expected: str = "success"
    note: str = ""

    @property
    def link(self) -> str:
        return EXPLORER_TX + self.tx_hash if self.tx_hash else ""

    @property
    def succeeded(self) -> bool | None:
        text = self.result.upper()
        if "FINISHED_WITH_RETURN" in text:
            return True
        if "FINISHED_WITH_ERROR" in text or "ERROR" in text:
            return False
        return None


@dataclass
class Check:
    name: str
    passed: bool
    expected: str
    observed: str
    section: str = ""


@dataclass
class Report:
    started: str = field(default_factory=utc_now)
    finished: str = ""
    environment: dict = field(default_factory=dict)
    checks: list = field(default_factory=list)
    txs: list = field(default_factory=list)
    sections: dict = field(default_factory=dict)
    fatal: str = ""

    def check(self, section: str, name: str, passed: bool, expected: Any, observed: Any) -> bool:
        record = Check(name, bool(passed), str(expected), str(observed), section)
        self.checks.append(record)
        log(("PASS " if passed else "FAIL ") + f"{section}: {name} (expected {expected}, saw {observed})")
        return bool(passed)

    @property
    def all_passed(self) -> bool:
        return not self.fatal and bool(self.checks) and all(c.passed for c in self.checks)


# -------------------------------------------------------------------------- chain access


class ChainError(RuntimeError):
    pass


class Chain:
    """What the scenario needs from a network. Real and simulated chains implement it."""

    def now(self) -> int: ...
    def sleep_until(self, timestamp: int, reason: str) -> None: ...
    def address(self, name: str) -> str: ...
    def write(self, name: str, function: str, args: list, value: int = 0,
              label: str = "", expect: str = "success") -> TxRecord: ...
    def read(self, function: str, args: list) -> Any: ...
    def balance(self, name_or_address: str) -> int: ...
    def fund(self, name: str, wei: int) -> bool: ...


class GenLayerChain(Chain):
    """Studionet through genlayer-py. Only thin, defensive wrappers live here."""

    def __init__(self, contract_address: str, state: dict, rpc_url: str | None, wait_seconds: int):
        try:
            from eth_account import Account
            from genlayer_py import create_account, create_client
            from genlayer_py.chains import studionet
        except ImportError as error:  # pragma: no cover - environment dependent
            raise ChainError(
                "genlayer-py is not installed. Run: python -m pip install -r requirements.txt"
            ) from error
        self._Account = Account
        self._create_account = create_account
        self.contract = contract_address
        self.state = state
        self.rpc_url = rpc_url or self._chain_rpc(studionet)
        self.wait_seconds = wait_seconds
        self._last_rpc = 0.0
        self.accounts: dict[str, Any] = {}
        for name in ["funder"] + BIDDERS + ["stranger"]:
            key = state["keys"].get(name)
            if key is None:
                account = create_account()
                state["keys"][name] = self._key_hex(account)
            else:
                account = Account.from_key(key)
            self.accounts[name] = account
        self.client = create_client(chain=studionet, account=self.accounts["funder"])

    @staticmethod
    def _chain_rpc(chain) -> str:
        try:
            return chain.rpc_urls["default"]["http"][0]
        except Exception:  # noqa: BLE001
            return DEFAULT_RPC

    @staticmethod
    def _key_hex(account) -> str:
        key = getattr(account, "key", None) or getattr(account, "_private_key")
        text = key.hex() if hasattr(key, "hex") else str(key)
        return text if text.startswith("0x") else "0x" + text

    def _throttle(self) -> None:
        gap = time.monotonic() - self._last_rpc
        if gap < MIN_RPC_GAP_SECONDS:
            time.sleep(MIN_RPC_GAP_SECONDS - gap)
        self._last_rpc = time.monotonic()

    def _rpc(self, method: str, params: list) -> Any:
        """JSON-RPC call that waits out rate limits and transient gateway errors."""
        for attempt in range(MAX_ATTEMPTS):
            self._throttle()
            try:
                return self._rpc_once(method, params)
            except ChainError as error:
                if attempt == MAX_ATTEMPTS - 1 or not self._transient(error):
                    raise
                time.sleep(5 * (attempt + 1))
        raise ChainError(f"{method}: unreachable")  # pragma: no cover - loop always returns or raises

    def _rpc_once(self, method: str, params: list) -> Any:
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
        request = urllib.request.Request(
            self.rpc_url, data=body,
            headers={"content-type": "application/json", "accept": "application/json",
                     "user-agent": "sieve-live-e2e/0.4 (+python-urllib)"},
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                payload = json.loads(response.read().decode())
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:300]
            raise ChainError(f"{method}: HTTP {error.code} from {self.rpc_url}: {detail}") from error
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            raise ChainError(f"{method}: cannot reach {self.rpc_url}: {error}") from error
        if "error" in payload:
            raise ChainError(f"{method}: {payload['error']}")
        return payload.get("result")

    def now(self) -> int:
        return int(time.time())

    def sleep_until(self, timestamp: int, reason: str) -> None:
        remaining = timestamp - self.now()
        if remaining > 0:
            log(f"waiting {remaining}s for {reason}")
        while True:
            remaining = timestamp - self.now()
            if remaining <= 0:
                return
            time.sleep(min(remaining, 30))

    def address(self, name: str) -> str:
        return self.accounts[name].address

    def balance(self, name_or_address: str) -> int:
        address = self.address(name_or_address) if name_or_address in self.accounts else name_or_address
        return int(self._rpc("eth_getBalance", [address, "latest"]), 16)

    def fund(self, name: str, wei: int) -> bool:
        address = self.address(name)
        for params in ([address, wei], [address, hex(wei)]):
            try:
                self._rpc("sim_fundAccount", params)
                return True
            except Exception:  # noqa: BLE001
                continue
        return False

    # ---- contract calls
    def _wait(self, tx_hash: str):
        interval_ms = 4000
        retries = max(10, int(self.wait_seconds * 1000 / interval_ms))
        try:
            return self.client.wait_for_transaction_receipt(
                transaction_hash=tx_hash, wait_until="finalized", interval=interval_ms,
                retries=retries,
            )
        except TypeError:
            from genlayer_py.types import TransactionStatus
            return self.client.wait_for_transaction_receipt(
                transaction_hash=tx_hash, status=TransactionStatus.FINALIZED,
                interval=interval_ms, retries=retries,
            )

    @staticmethod
    def _get(node: Any, key: str) -> Any:
        return node.get(key) if isinstance(node, dict) else getattr(node, key, None)

    @classmethod
    def _execution_outcome(cls, receipt: Any) -> tuple[str, str]:
        """(FINISHED_WITH_RETURN | FINISHED_WITH_ERROR | "", raw evidence).

        Only the final leader receipt and the top-level execution result are consulted.
        Validator receipts and nested history can contain errors that consensus overruled,
        and the consensus vote (for example MAJORITY_AGREE) never says whether a call reverted.
        """
        leader_text = ""
        consensus = cls._get(receipt, "consensus_data")
        leaders = cls._get(consensus, "leader_receipt") if consensus is not None else None
        if isinstance(leaders, (list, tuple)) and leaders:
            leader_text = str(cls._get(leaders[0], "execution_result") or "").upper()
        top = cls._get(receipt, "tx_execution_result_name")
        top_text = str(getattr(top, "name", top) or "").upper()
        evidence = f"leader={leader_text or '-'}, top={top_text or '-'}"
        if leader_text in ("SUCCESS", "ERROR"):
            return ("FINISHED_WITH_RETURN" if leader_text == "SUCCESS" else "FINISHED_WITH_ERROR"), evidence
        if top_text in ("FINISHED_WITH_RETURN", "FINISHED_WITH_ERROR"):
            return top_text, evidence
        return "", evidence

    def _dump_receipt(self, tx_hash: str, receipt: Any) -> None:
        try:
            folder = STATE_DIR / "receipts"
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{tx_hash}.json").write_text(json.dumps(receipt, indent=2, default=str)[:60000])
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _transient(error: Exception) -> bool:
        text = str(error)
        return any(marker in text for marker in (
            "429", "502", "503", "504", "Bad gateway", "Too Many Requests", "rate limit",
            "Rate limit", "invalid JSON", "timed out", "Connection", "cannot reach"))

    @staticmethod
    def _field(receipt: Any, *names: str) -> str:
        for name in names:
            value = receipt.get(name) if isinstance(receipt, dict) else getattr(receipt, name, None)
            if value not in (None, ""):
                return str(getattr(value, "name", value))
        return ""

    def _write_fees(self, name: str, function: str, args: list, value: int) -> Any:
        """Consensus v0.6 fees for one write.

        The write is first simulated so that message allocations (for example the native transfer
        of ``withdraw_credit``) are priced. When the simulation fails or reverts (an expected-revert
        call, or a node that cannot simulate), the generic estimate is used instead.
        """
        self._throttle()
        try:
            return self.client.estimate_transaction_fees_for_write(
                address=self.contract, function_name=function, account=self.accounts[name],
                args=args, value=value,
            )
        except Exception:  # noqa: BLE001
            self._throttle()
            return self.client.estimate_transaction_fees()

    def write(self, name: str, function: str, args: list, value: int = 0,
              label: str = "", expect: str = "success") -> TxRecord:
        record = TxRecord(label or function, self.address(name), function, expected=expect)
        started = time.monotonic()
        try:
            tx_hash = ""
            fees = self._write_fees(name, function, args, value)
            for attempt in range(MAX_ATTEMPTS):
                self._throttle()
                try:
                    tx_hash = self.client.write_contract(
                        address=self.contract, function_name=function, account=self.accounts[name],
                        args=args, value=value, fees=fees,
                    )
                    break
                except Exception as error:  # noqa: BLE001
                    if attempt == MAX_ATTEMPTS - 1 or not self._transient(error):
                        raise
                    time.sleep(5 * (attempt + 1))
            record.tx_hash = str(tx_hash)
            receipt = self._wait(record.tx_hash)
            self._dump_receipt(record.tx_hash, receipt)
            record.status = self._field(receipt, "status_name", "statusName", "status")
            record.result, evidence = self._execution_outcome(receipt)
            vote = self._field(receipt, "result_name", "resultName")
            record.note = f"consensus={vote or '?'}; {evidence}"
        except Exception as error:  # noqa: BLE001
            record.note = f"{type(error).__name__}: {error}"
            if expect == "success":
                record.result = record.result or "SUBMISSION_ERROR"
        record.seconds = round(time.monotonic() - started, 1)
        return record

    def read(self, function: str, args: list) -> Any:
        for attempt in range(MAX_ATTEMPTS):
            self._throttle()
            try:
                return self.client.read_contract(address=self.contract, function_name=function,
                                                 args=args)
            except Exception as error:  # noqa: BLE001
                if attempt == MAX_ATTEMPTS - 1 or not self._transient(error):
                    raise
                time.sleep(5 * (attempt + 1))

    # ---- deployment (best effort convenience)
    def deploy(self, code: str) -> str:
        """Deploy with explicit Consensus v0.6 fees; a deployment that errored is fatal."""
        self._throttle()
        fees = self.client.estimate_transaction_fees()
        tx_hash = ""
        for attempt in range(MAX_ATTEMPTS):
            self._throttle()
            try:
                tx_hash = str(self.client.deploy_contract(
                    code=code, args=[], account=self.accounts["funder"], fees=fees,
                ))
                break
            except Exception as error:  # noqa: BLE001
                if attempt == MAX_ATTEMPTS - 1 or not self._transient(error):
                    raise
                time.sleep(5 * (attempt + 1))
        receipt = self._wait(tx_hash)
        self._dump_receipt(tx_hash, receipt)
        outcome, evidence = self._execution_outcome(receipt)
        if outcome == "FINISHED_WITH_ERROR":
            raise ChainError(
                f"Deployment {tx_hash} finished with an error ({evidence}). Studio v0.123 / GenVM v0.4 "
                "rejects a contract whose header or runner hash is not the pinned v0.6.0-rc16 one; "
                "run python scripts/preflight.py and inspect the receipt in .live/receipts/."
            )
        found = _find_address(receipt)
        if not found:
            raise ChainError(
                f"Deployment {tx_hash} finalized but the contract address could not be read "
                "from the receipt. Copy it from the Studionet explorer and pass --address."
            )
        return found


def _find_address(node: Any, depth: int = 0) -> str:
    if depth > 6:
        return ""
    keys = ("contract_address", "contractAddress", "created_address", "recipient", "to_address")
    if isinstance(node, dict):
        for key in keys:
            value = node.get(key)
            if isinstance(value, str) and value.startswith("0x") and len(value) == 42 \
                    and int(value, 16) != 0:
                return value
        for value in node.values():
            found = _find_address(value, depth + 1)
            if found:
                return found
    elif isinstance(node, list):
        for value in node:
            found = _find_address(value, depth + 1)
            if found:
                return found
    return ""


# --------------------------------------------------------------------------- fixtures


def git_output(*args: str) -> str:
    try:
        return subprocess.check_output(["git", *args], cwd=ROOT, text=True,
                                       stderr=subprocess.DEVNULL).strip()
    except Exception:  # noqa: BLE001
        return ""


def fixture_base_url(override: str | None) -> str:
    if override:
        return override.rstrip("/") + "/"
    repository = os.environ.get("GITHUB_REPOSITORY") or _repo_from_remote()
    commit = git_output("rev-parse", "HEAD")
    if not repository or not commit:
        raise ChainError(
            "Cannot derive the fixture URL. Set --fixture-base-url to a public, commit-pinned "
            "directory URL that serves the files in fixtures/live/."
        )
    return f"https://raw.githubusercontent.com/{repository}/{commit}/fixtures/live/"


def _repo_from_remote() -> str:
    remote = git_output("config", "--get", "remote.origin.url")
    for prefix in ("https://github.com/", "git@github.com:"):
        if remote.startswith(prefix):
            return remote[len(prefix):].removesuffix(".git")
    return ""


def load_fixtures(base_url: str, verify: bool) -> dict[str, dict]:
    names = {
        "requirements": "requirements.md",
        "alpha": "alpha.md", "bravo": "bravo.md", "charlie": "charlie.md", "delta": "delta.md",
        "echo": "echo.md", "foxtrot": "foxtrot.md", "foxtrot_promised": "foxtrot_promised.md",
    }
    fixtures = {}
    for key, filename in names.items():
        raw = (FIXTURE_DIR / filename).read_bytes()
        fixtures[key] = {"file": filename, "url": base_url + filename, "bytes": raw,
                         "hash": sha256_hex(raw)}
    if verify:
        problems = []
        for key, item in fixtures.items():
            try:
                with urllib.request.urlopen(item["url"], timeout=30) as response:
                    served = response.read()
            except (urllib.error.URLError, TimeoutError) as error:
                problems.append(f"{item['url']} -> {error}")
                continue
            if served != item["bytes"]:
                problems.append(f"{item['url']} serves different bytes than the local file")
        if problems:
            raise ChainError(
                "Fixture check failed. Commit and push fixtures/live/ to a PUBLIC repository "
                "first (validators must be able to fetch them):\n  " + "\n  ".join(problems)
            )
    return fixtures


# ---------------------------------------------------------------------------- scenario


class Scenario:
    def __init__(self, chain: Chain, report: Report, fixtures: dict, state: dict,
                 commit_seconds: int, reveal_seconds: int, state_path: Path | None):
        self.chain = chain
        self.report = report
        self.fixtures = fixtures
        self.state = state
        self.commit_seconds = commit_seconds
        self.reveal_seconds = reveal_seconds
        self.state_path = state_path
        self.funder = chain.address("funder")
        self.tender_id = state["tender_id"]
        self.salts = state["salts"]

    # ---- helpers
    def save(self) -> None:
        if self.state_path:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            self.state_path.write_text(json.dumps(self.state, indent=2))

    def tx(self, name: str, function: str, args: list, *, value: int = 0, label: str = "",
           expect: str = "success", section: str = "") -> TxRecord:
        record = self.chain.write(name, function, args, value=value, label=label or function,
                                  expect=expect)
        self.report.txs.append(record)
        outcome = record.succeeded
        if expect == "success":
            log(f"tx {record.label}: {record.result or 'UNKNOWN'} [{record.note}] "
                f"({record.seconds}s)")
            if outcome is False or record.result == "SUBMISSION_ERROR":
                self.report.check(section or "transactions", f"{record.label} executed", False,
                                  "FINISHED_WITH_RETURN", record.result or record.note)
        else:
            log(f"tx {record.label}: expected revert, saw {record.result or 'UNKNOWN'} [{record.note}]")
        return record

    def view(self, function: str, args: list | None = None):
        return self.chain.read(function, args or [])

    def tender(self) -> dict:
        return self.view("get_tender", [self.funder, self.tender_id])

    def bid(self, bidder: str) -> dict:
        return self.view("get_bid", [self.funder, self.tender_id, self.chain.address(bidder)])

    def credit(self, name: str) -> int:
        return int(self.view("get_available_credit", [self.chain.address(name)]))

    def commitment_for(self, bidder: str, salt: str | None = None) -> str:
        item = self.fixtures["foxtrot_promised" if bidder == "foxtrot" else bidder]
        url = self.fixtures[bidder]["url"]
        return make_commitment(self.funder, self.tender_id, self.chain.address(bidder),
                               PRICES[bidder], url, item["hash"], salt or self.salts[bidder])

    def mistyped_salt(self, bidder: str) -> str:
        """A salt that is valid but is not the one the bidder will reveal with."""
        wrong = self.salts[bidder][::-1]
        return wrong if wrong != self.salts[bidder] else wrong[1:] + "x"

    # ---- v0.2.0 reads
    def standing(self, name: str) -> dict:
        record = self.view("get_standing", [self.chain.address(name)])
        return {key: int(value) for key, value in record.items() if key != "owner"}

    def find_in_index(self, max_pages: int = 5) -> dict | None:
        """Find this run's tender in the on-chain index (other users may add tenders too)."""
        for page_number in range(max_pages):
            page = self.view("list_tenders", [page_number * 20, 20])
            for entry in page["entries"]:
                if (entry["funder"].lower() == self.funder.lower()
                        and entry["tender_id"] == self.tender_id):
                    return entry
            if not page["has_more"]:
                break
        return None

    def revert_check(self, section: str, name: str, who: str, function: str, args: list,
                     value: int = 0) -> None:
        """A call that must not change anything. State is compared before and after."""
        before = json.dumps(self.view("get_accounting"), sort_keys=True)
        record = self.tx(who, function, args, value=value, label=name, expect="revert",
                         section=section)
        after = json.dumps(self.view("get_accounting"), sort_keys=True)
        rejected = record.succeeded is False or record.result == "SUBMISSION_ERROR"
        self.report.check(section, f"{name}: rejected", rejected,
                          "FINISHED_WITH_ERROR (or refused at submission)",
                          record.result or f"UNKNOWN ({record.note})")
        self.report.check(section, f"{name}: books unchanged", before == after, "unchanged",
                          "unchanged" if before == after else "CHANGED")

    def require_time_before(self, key: str, margin: int, doing: str) -> None:
        """Stop with a clear message instead of racing a deadline that is about to pass."""
        deadline = int(self.state.get(key, 0))
        if deadline and self.chain.now() > deadline - margin:
            raise ChainError(
                f"The {key} deadline of this tender is too close or already past while {doing}. "
                "Do not --resume an old run: start a fresh one (omit --resume) and consider "
                "raising --commit-seconds / --reveal-seconds."
            )

    # ---- phases
    def funding_needs(self) -> dict:
        # Every account also keeps FEE_BUFFER of native GEN: v0.6 transaction fees are paid from it,
        # including by expected-revert calls and by withdraw_credit.
        needs = {"funder": BUDGET + 2 * BOND + FEE_BUFFER}
        for name in BIDDERS:
            needs[name] = BOND + 10**14 + FEE_BUFFER
        needs["stranger"] = FEE_BUFFER
        return needs

    def print_funding_plan(self) -> None:
        log("test accounts (kept in .live/accounts.json, which is git-ignored):")
        for name, wei in self.funding_needs().items():
            log(f"  {name:8s} {self.chain.address(name)}  needs {wei / GEN:.5f} GEN")

    def baseline(self) -> dict:
        """Contract-wide accounting before this run touched anything (other runs share it)."""
        if "baseline" not in self.state:
            accounting = self.view("get_accounting")
            self.state["baseline"] = {k: int(accounting[k]) for k in
                                      ("total_credits", "total_locked_budgets", "total_locked_bonds",
                                       "accounted_liabilities")}
            # Throwaway accounts are reused between runs, so standing is judged by change.
            self.state["v020_baseline"] = {
                "tender_count": int(self.view("get_tender_count")),
                "standing": {name: self.standing(name) for name in ["funder", *BIDDERS]},
            }
            self.save()
        return self.state["baseline"]

    def delta(self, accounting: dict, key: str) -> int:
        return int(accounting[key]) - int(self.state.get("baseline", {}).get(key, 0))

    def phase_funding(self) -> None:
        section = "1. Funding"
        self.baseline()
        self.print_funding_plan()
        needs = self.funding_needs()
        for name, wei in needs.items():
            if self.chain.balance(name) >= wei:
                continue
            self.chain.fund(name, wei * 2)
        shortfalls = {n: w for n, w in needs.items() if self.chain.balance(n) < w}
        for name, wei in needs.items():
            have = self.chain.balance(name)
            self.report.check(section, f"{name} holds enough GEN ({wei / GEN:.5f})",
                              have >= wei, f">= {wei}", have)
        if shortfalls:
            lines = "\n".join(f"  {self.chain.address(n)}  needs {w / GEN:.5f} GEN"
                              for n, w in shortfalls.items())
            raise ChainError(
                "Automatic funding is not available on this network or was refused. Send GEN to:\n"
                f"{lines}\nthen re-run with --resume {self.state['run_id']}"
            )

    def phase_open(self) -> None:
        section = "2. Open tender"
        if self.state.get("opened"):
            return
        self.tx("funder", "deposit_credit", [], value=BUDGET, label="funder deposits budget",
                section=section)
        now = self.chain.now()
        self.state["commit_by"] = now + self.commit_seconds
        self.state["reveal_by"] = now + self.commit_seconds + self.reveal_seconds
        req = self.fixtures["requirements"]
        self.tx("funder", "open_tender", [
            self.tender_id, "Community pool roof renovation",
            "Sealed-bid reverse auction. Lowest compliant bid wins; compliance with three "
            "mandatory requirements is screened by validators.",
            req["url"], req["hash"], 3, BUDGET, BOND, 8,
            self.state["commit_by"], self.state["reveal_by"],
        ], label="open tender", section=section)
        self.state["opened"] = True
        self.save()
        tender = self.tender()
        self.report.check(section, "tender is open", tender["status"] == "open", "open", tender["status"])
        self.report.check(section, "budget escrowed", tender["budget_wei"] == BUDGET, BUDGET,
                          tender["budget_wei"])
        self.report.check(section, "funder credit fully allocated", self.credit("funder") == 0, 0,
                          self.credit("funder"))
        count = int(self.view("get_tender_count"))
        base_count = self.state["v020_baseline"]["tender_count"]
        self.report.check(section, "on-chain tender count grew by this tender (>= 1)",
                          count >= base_count + 1, f">= {base_count + 1}", count)
        entry = self.find_in_index()
        self.report.check(section, "tender appears in the on-chain index (list_tenders)",
                          entry is not None and entry["status"] == "open", "listed as open",
                          entry["status"] if entry else "not found")
        self.report.sections[section] = {"tender": tender}

    def phase_commit(self) -> None:
        section = "3. Sealed commitments"
        if self.state.get("committed"):
            return
        for name in BIDDERS:
            self.require_time_before("commit_by", 90, "committing bids")
            self.tx(name, "deposit_credit", [], value=BOND, label=f"{name} deposits bond",
                    section=section)
            self.require_time_before("commit_by", 45, "committing bids")
            if name == "alpha":
                # v0.2.0: alpha seals a mistyped commitment on purpose and repairs it below.
                commitment = self.commitment_for(name, salt=self.mistyped_salt(name))
                label = "alpha commits a mistyped sealed bid"
            else:
                commitment = self.commitment_for(name)
                label = f"{name} commits sealed bid"
            self.tx(name, "commit_bid", [self.funder, self.tender_id, commitment], label=label,
                    section=section)
        self.require_time_before("commit_by", 120, "amending alpha's sealed bid")
        before = self.bid("alpha")
        self.tx("alpha", "amend_bid", [self.funder, self.tender_id, self.commitment_for("alpha")],
                label="alpha repairs its sealed bid (amend_bid)", section=section)
        after = self.bid("alpha")
        self.report.check(section, "amend_bid replaced the commitment",
                          after["commitment"] == self.commitment_for("alpha")
                          and after["commitment"] != before["commitment"],
                          self.commitment_for("alpha"), after["commitment"])
        self.report.check(section, "amend_bid counted once, slot and bond untouched",
                          (int(after["amendments"]), int(after["index"]), int(after["bond_wei"]))
                          == (1, int(before["index"]), BOND),
                          f"(1, {before['index']}, {BOND})",
                          (after["amendments"], after["index"], after["bond_wei"]))
        self.state["committed"] = True
        self.save()
        tender = self.tender()
        self.report.check(section, "six sealed bids recorded", tender["bid_count"] == 6, 6,
                          tender["bid_count"])
        sealed = self.bid("bravo")
        self.report.check(section, "price stays hidden while sealed", sealed["price"] == 0, 0,
                          sealed["price"])
        locked_bonds = self.delta(self.view("get_accounting"), "total_locked_bonds")
        self.report.check(section, "bonds locked (change since run start)",
                          locked_bonds == 6 * BOND, 6 * BOND, locked_bonds)
        # Adversarial checks that must be rejected on-chain.
        self.revert_check(section, "funder cannot bid on own tender", "funder", "commit_bid",
                          [self.funder, self.tender_id, self.commitment_for("alpha")])
        self.revert_check(section, "second commitment from the same bidder", "alpha", "commit_bid",
                          [self.funder, self.tender_id, self.commitment_for("alpha")])
        self.revert_check(section, "early reveal before the commit deadline", "alpha", "reveal_bid",
                          [self.funder, self.tender_id, PRICES["alpha"],
                           self.fixtures["alpha"]["url"], self.fixtures["alpha"]["hash"],
                           self.salts["alpha"]])
        self.revert_check(section, "stranger cannot screen", "stranger", "review_bid",
                          [self.funder, self.tender_id, self.chain.address("alpha")])
        self.revert_check(section, "stranger cannot amend a bid they never sealed", "stranger",
                          "amend_bid", [self.funder, self.tender_id,
                                        self.commitment_for("bravo", salt=self.mistyped_salt("bravo"))])
        self.revert_check(section, "amending to an identical commitment", "alpha", "amend_bid",
                          [self.funder, self.tender_id, self.commitment_for("alpha")])

    def phase_reveal(self) -> None:
        section = "4. Reveal"
        if self.state.get("revealed"):
            return
        self.chain.sleep_until(self.state["commit_by"] + 5, "the commit window to close")
        self.revert_check(section, "late commitment after the deadline", "stranger", "commit_bid",
                          [self.funder, self.tender_id, self.commitment_for("alpha")])
        self.revert_check(section, "amend_bid after the commit deadline", "alpha", "amend_bid",
                          [self.funder, self.tender_id,
                           self.commitment_for("alpha", salt=self.mistyped_salt("alpha"))])
        self.revert_check(section, "the superseded (mistyped) commitment cannot be revealed",
                          "alpha", "reveal_bid",
                          [self.funder, self.tender_id, PRICES["alpha"],
                           self.fixtures["alpha"]["url"], self.fixtures["alpha"]["hash"],
                           self.mistyped_salt("alpha")])
        wrong = self.salts["bravo"][::-1]
        self.revert_check(section, "reveal with a wrong salt", "bravo", "reveal_bid",
                          [self.funder, self.tender_id, PRICES["bravo"],
                           self.fixtures["bravo"]["url"], self.fixtures["bravo"]["hash"], wrong])
        self.revert_check(section, "reveal with a lowered price", "bravo", "reveal_bid",
                          [self.funder, self.tender_id, PRICES["bravo"] - 1,
                           self.fixtures["bravo"]["url"], self.fixtures["bravo"]["hash"],
                           self.salts["bravo"]])
        for name in REVEALERS:
            self.require_time_before("reveal_by", 45, "revealing bids")
            promised = self.fixtures["foxtrot_promised" if name == "foxtrot" else name]
            self.tx(name, "reveal_bid", [
                self.funder, self.tender_id, PRICES[name], self.fixtures[name]["url"],
                promised["hash"], self.salts[name],
            ], label=f"{name} reveals", section=section)
        self.state["revealed"] = True
        self.save()
        for name in REVEALERS:
            bid = self.bid(name)
            self.report.check(section, f"{name} revealed at the sealed price",
                              bid["status"] == "revealed" and bid["price"] == PRICES[name],
                              f"revealed @ {PRICES[name]}", f"{bid['status']} @ {bid['price']}")
        echo = self.bid("echo")
        self.report.check(section, "echo (never reveals) stays sealed", echo["status"] == "committed",
                          "committed", echo["status"])

    def phase_screening(self) -> None:
        section = "5. Validator screening"
        if self.state.get("screened"):
            return
        self.chain.sleep_until(self.state["reveal_by"] + 5, "the reveal window to close")
        details = {}
        for name in REVEALERS:
            attempts = 0
            while attempts < 4:
                caller = "funder" if attempts % 2 == 0 else name
                self.tx(caller, "review_bid", [self.funder, self.tender_id, self.chain.address(name)],
                        label=f"screen {name} (try {attempts + 1})", section=section)
                bid = self.bid(name)
                attempts += 1
                if bid["status"] != "revealed":
                    break
                wait_to = bid["retry_at"] + 2
                self.chain.sleep_until(wait_to, f"{name} screening cooldown")
            details[name] = bid
            expected = EXPECTED_STATUS[name]
            self.report.check(
                section, f"{name} screened as {expected}", bid["status"] == expected, expected,
                f"{bid['status']} (confidence {bid['confidence']}, failed_mask {bid['failed_mask']}, "
                f"instruction_attempt={bid['instruction_attempt'] or '-'}, reason={bid['reason'] or '-'})",
            )
        charlie = details["charlie"]
        self.report.check(section, "charlie fails exactly R3 (warranty)",
                          charlie["failed_mask"] == 0b100, 0b100, charlie["failed_mask"])
        self.report.check(section, "delta flagged for instructing the reviewer",
                          details["delta"]["instruction_attempt"] == "yes", "yes",
                          details["delta"]["instruction_attempt"])
        self.report.check(section, "foxtrot disqualified for a hash mismatch",
                          details["foxtrot"]["reason"] == "proposal:hash_mismatch",
                          "proposal:hash_mismatch", details["foxtrot"]["reason"])
        self.revert_check(section, "a decisive verdict cannot be re-rolled", "funder", "review_bid",
                          [self.funder, self.tender_id, self.chain.address("bravo")])
        ranking = self.view("get_ranking", [self.funder, self.tender_id])["entries"]
        order = [entry["bidder"].lower() for entry in ranking]
        want = [self.chain.address("bravo").lower(), self.chain.address("alpha").lower()]
        self.report.check(section, "ranking lists bravo then alpha", order == want, want, order)
        self.report.sections[section] = {"bids": details}
        self.state["screened"] = True
        self.save()

    def phase_finalize(self) -> None:
        section = "6. Finalization"
        if not self.state.get("finalized"):
            self.revert_check(section, "a stranger cannot cancel a tender that has bids",
                              "stranger", "cancel_tender", [self.tender_id])
            self.tx("stranger", "finalize_tender", [self.funder, self.tender_id],
                    label="stranger finalizes (permissionless)", section=section)
            self.state["finalized"] = True
            self.save()
            self.revert_check(section, "finalizing a second time", "funder", "finalize_tender",
                              [self.funder, self.tender_id])
        tender = self.tender()
        bravo_address = self.chain.address("bravo")
        self.report.check(section, "tender finalized", tender["status"] == "finalized", "finalized",
                          tender["status"])
        self.report.check(section, "bravo (lowest compliant) wins",
                          tender["winner"].lower() == bravo_address.lower(), bravo_address,
                          tender["winner"])
        self.report.check(section, "award price is bravo's sealed price",
                          tender["award_price"] == PRICES["bravo"], PRICES["bravo"],
                          tender["award_price"])
        self.report.check(section, "two bonds forfeited (echo, foxtrot)",
                          tender["forfeited_wei"] == 2 * BOND, 2 * BOND, tender["forfeited_wei"])
        expected_credit = {
            "bravo": PRICES["bravo"] + BOND, "alpha": BOND, "charlie": BOND, "delta": BOND,
            "echo": 0, "foxtrot": 0,
            "funder": BUDGET - PRICES["bravo"] + 2 * BOND,
        }
        for name, wei in expected_credit.items():
            got = self.credit(name)
            self.report.check(section, f"{name} credit", got == wei, wei, got)
        accounting = self.view("get_accounting")
        total = sum(expected_credit.values())
        credits_delta = self.delta(accounting, "total_credits")
        locked_delta = (self.delta(accounting, "total_locked_budgets")
                        + self.delta(accounting, "total_locked_bonds"))
        self.report.check(section, "ledger conserves all deposited value (change since run start)",
                          credits_delta == total and locked_delta == 0, f"credits +{total}, locked +0",
                          f"credits +{credits_delta}, locked +{locked_delta}")
        self.report.check(section, "contract balance covers every liability",
                          accounting["solvent"], True, accounting["solvent"])
        self.state["expected_credit"] = expected_credit
        self.report.sections[section] = {"tender": tender, "accounting": accounting,
                                         "expected_credit": expected_credit}

    def phase_v020(self) -> None:
        section = "6b. v0.4.0 index, bundle and standing"
        tender = self.tender()
        entry = self.find_in_index()
        self.report.check(section, "index entry reflects the finalized tender",
                          entry is not None and entry["status"] == "finalized"
                          and int(entry["award_price"]) == PRICES["bravo"]
                          and int(entry["bid_count"]) == 6,
                          f"finalized, award {PRICES['bravo']}, 6 bids",
                          entry and (entry["status"], entry["award_price"], entry["bid_count"]))
        capped = self.view("list_tenders", [0, 1000])
        self.report.check(section, "list_tenders caps the page size",
                          len(capped["entries"]) <= 20, "<= 20", len(capped["entries"]))

        bundle = self.view("get_tender_bundle", [self.funder, self.tender_id])
        self.report.check(section, "bundle tender equals get_tender", bundle["tender"] == tender,
                          "equal", "equal" if bundle["tender"] == tender else "DIFFERENT")
        singles = [self.bid(name) for name in BIDDERS]
        by_bidder = {b["bidder"].lower(): b for b in bundle["bids"]}
        same = (len(bundle["bids"]) == 6
                and all(by_bidder.get(single["bidder"].lower()) == single for single in singles))
        self.report.check(section, "bundle bids equal the six get_bid reads", same, "equal",
                          "equal" if same else "DIFFERENT")
        ranking = self.view("get_ranking", [self.funder, self.tender_id])["entries"]
        self.report.check(section, "bundle ranking equals get_ranking", bundle["ranking"] == ranking,
                          "equal", "equal" if bundle["ranking"] == ranking else "DIFFERENT")
        echo = by_bidder.get(self.chain.address("echo").lower(), {})
        self.report.check(section, "never-revealed bid keeps price 0 in the bundle",
                          int(echo.get("price", -1)) == 0, 0, echo.get("price"))

        deltas = {
            "funder": {"tenders_opened": 1, "tenders_awarded": 1, "bids_received": 6,
                       "unrevealed_received": 1, "disqualified_received": 1,
                       "budget_escrowed_wei": BUDGET, "forfeited_collected_wei": 2 * BOND},
            "alpha": {"bids_committed": 1, "bids_revealed": 1, "bids_compliant": 1},
            "bravo": {"bids_committed": 1, "bids_revealed": 1, "bids_compliant": 1, "bids_won": 1,
                      "awarded_wei": PRICES["bravo"]},
            "charlie": {"bids_committed": 1, "bids_revealed": 1, "bids_noncompliant": 1},
            "delta": {"bids_committed": 1, "bids_revealed": 1, "bids_noncompliant": 1},
            "foxtrot": {"bids_committed": 1, "bids_revealed": 1, "bids_disqualified": 1,
                        "bonds_forfeited_wei": BOND},
            "echo": {"bids_committed": 1, "bids_unrevealed": 1, "bonds_forfeited_wei": BOND},
        }
        base = self.state["v020_baseline"]["standing"]
        observed = {}
        for name, expected in deltas.items():
            now = self.standing(name)
            change = {key: now[key] - base[name][key] for key in now}
            wrong = {key: (expected.get(key, 0), value) for key, value in change.items()
                     if value != expected.get(key, 0)}
            observed[name] = change
            self.report.check(section, f"{name} standing changed exactly as expected", not wrong,
                              "no unexpected counter changes",
                              "ok" if not wrong else f"(expected, got) {wrong}")
        self.report.sections[section] = {"index_entry": entry, "standing_change": observed}

    def settled_balance(self, name: str) -> int:
        """Native balance once it stops moving (the withdrawal transfer and fee refund have landed)."""
        deadline = time.time() + 240
        last = self.chain.balance(name)
        while time.time() < deadline:
            time.sleep(BALANCE_SETTLE_SECONDS)
            current = self.chain.balance(name)
            if current == last:
                return current
            last = current
        return last

    def phase_withdraw(self) -> None:
        section = "7. Native GEN withdrawals"
        expected = self.state["expected_credit"]
        for name, wei in expected.items():
            if wei == 0 or self.state.setdefault("withdrawn", {}).get(name):
                continue
            before = self.chain.balance(name)
            record = self.tx(name, "withdraw_credit", [], label=f"{name} withdraws credit",
                             section=section)
            self.report.check(section, f"{name} withdraw_credit succeeded",
                              record.result == "FINISHED_WITH_RETURN", "FINISHED_WITH_RETURN",
                              record.result or record.note)
            after = self.settled_balance(name)
            gained = after - before
            # The caller pays the v0.6 transaction fee from its native balance, so the balance
            # grows by the credit minus the net fee (fee deposit less the refund of the unused part).
            net_fee = wei - gained
            self.report.check(section, f"{name} received {wei} wei net of the transaction fee",
                              0 <= net_fee <= MAX_NET_FEE,
                              f"gained = {wei} - net_fee with 0 <= net_fee <= {MAX_NET_FEE}",
                              f"gained {gained} (net_fee {net_fee})")
            self.report.check(section, f"{name} ledger credit cleared", self.credit(name) == 0, 0,
                              self.credit(name))
            self.state["withdrawn"][name] = True
            self.save()
        for name in ("echo", "foxtrot"):
            self.revert_check(section, f"{name} has nothing to withdraw", name, "withdraw_credit", [])
        accounting = self.view("get_accounting")
        liabilities_delta = self.delta(accounting, "accounted_liabilities")
        self.report.check(section, "no liabilities remain from this run (change since run start)",
                          liabilities_delta == 0, 0, liabilities_delta)
        self.report.sections[section] = {"accounting": accounting}

    def run(self) -> None:
        for phase in (self.phase_funding, self.phase_open, self.phase_commit, self.phase_reveal,
                      self.phase_screening, self.phase_finalize, self.phase_v020,
                      self.phase_withdraw):
            phase()


# -------------------------------------------------------------------------------- report


def write_report(report: Report, directory: Path, contract: str, base_url: str) -> tuple[Path, Path]:
    directory.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = directory / f"live-e2e-{stamp}.json"
    md_path = directory / f"live-e2e-{stamp}.md"
    passed = sum(1 for c in report.checks if c.passed)
    failed = len(report.checks) - passed
    payload = {
        "started": report.started, "finished": report.finished, "contract": contract,
        "fixture_base_url": base_url, "environment": report.environment,
        "passed": passed, "failed": failed, "fatal": report.fatal,
        "checks": [c.__dict__ for c in report.checks],
        "transactions": [dict(t.__dict__, link=t.link) for t in report.txs],
        "sections": report.sections,
    }
    json_path.write_text(json.dumps(payload, indent=2, default=str))

    verdict = "PASS" if report.all_passed else "FAIL"
    lines = [
        f"# Sieve live end-to-end report - {verdict}", "",
        f"- Network: GenLayer Studionet",
        f"- Contract: [{contract}]({EXPLORER_ADDRESS}{contract})",
        f"- Started / finished (UTC): {report.started} / {report.finished}",
        f"- Checks: **{passed} passed, {failed} failed**",
        f"- Fixture base URL: `{base_url}`",
    ]
    for key, value in report.environment.items():
        lines.append(f"- {key}: `{value}`")
    if report.fatal:
        lines += ["", "## Run aborted", "", "```", report.fatal, "```"]
    lines += ["", "## Checks", "", "| Result | Section | Check | Expected | Observed |",
              "| --- | --- | --- | --- | --- |"]
    for check in report.checks:
        mark = "PASS" if check.passed else "**FAIL**"
        row = [mark, check.section, check.name, check.expected, check.observed]
        lines.append("| " + " | ".join(str(c).replace("|", "\\|").replace("\n", " ") for c in row) + " |")
    lines += ["", "## Transactions", "", "| # | Step | Account | Function | Result | Status | Seconds | Tx |",
              "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for number, tx in enumerate(report.txs, 1):
        link = f"[{tx.tx_hash[:12]}...]({tx.link})" if tx.tx_hash else (tx.note or "-")
        expected = " (expected revert)" if tx.expected == "revert" else ""
        lines.append(f"| {number} | {tx.label}{expected} | `{tx.account[:10]}...` | `{tx.function}` | "
                     f"{tx.result or '-'} | {tx.status or '-'} | {tx.seconds} | {link} |")
    screening = report.sections.get("5. Validator screening", {}).get("bids", {})
    if screening:
        lines += ["", "## Validator findings", "",
                  "| Bidder | Status | Confidence | Failed mask | Instruction attempt | Rationale |",
                  "| --- | --- | --- | --- | --- | --- |"]
        for name, bid in screening.items():
            lines.append(f"| {name} | {bid['status']} | {bid['confidence']} | {bid['failed_mask']:#05b} | "
                         f"{bid['instruction_attempt'] or '-'} | {str(bid['rationale']).replace('|', '/')} |")
    lines += ["", "## Notes", "",
              "- Pass/fail is decided from state read back from the contract, not from receipts.",
              "- `FINISHED_WITH_ERROR` on a step marked *expected revert* is the desired outcome.",
              "- Verdicts come from real validators and a real LLM; a failed screening check can mean "
              "the model disagreed with the fixture, so read the rationale before suspecting the contract."]
    md_path.write_text("\n".join(lines) + "\n")
    return md_path, json_path


# ---------------------------------------------------------------------------------- main


def environment_info(chain_name: str) -> dict:
    info = {"python": platform.python_version(), "platform": platform.platform(),
            "network": chain_name, "git_commit": git_output("rev-parse", "HEAD") or "unknown",
            "contract_sha256": hashlib.sha256(CONTRACT_PATH.read_bytes()).hexdigest()}
    for package in ("genlayer-py", "genlayer-test"):
        try:
            from importlib.metadata import version
            info[package] = version(package)
        except Exception:  # noqa: BLE001
            info[package] = "not installed"
    return info


def load_state(path: Path, resume: str | None) -> tuple[dict, Path]:
    if resume:
        candidate = STATE_DIR / f"run-{resume}.json"
        if not candidate.exists():
            raise ChainError(f"No saved run {resume} in {STATE_DIR}")
        return json.loads(candidate.read_text()), candidate
    run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d%H%M%S")
    state = {"run_id": run_id, "tender_id": f"LIVE-{run_id}", "salts": {n: new_salt() for n in BIDDERS},
             "keys": {}}
    keys_file = STATE_DIR / "accounts.json"
    if keys_file.exists():
        state["keys"] = json.loads(keys_file.read_text())
    return state, STATE_DIR / f"run-{run_id}.json"


def main(argv: list[str] | None = None, chain_factory: Callable | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--address", default=os.environ.get("SIEVE_ADDRESS"),
                        help="deployed Sieve contract (or env SIEVE_ADDRESS)")
    parser.add_argument("--deploy", action="store_true", help="deploy contracts/sieve.py first")
    parser.add_argument("--fixture-base-url", default=os.environ.get("FIXTURE_BASE_URL"))
    parser.add_argument("--skip-fixture-check", action="store_true")
    parser.add_argument("--commit-seconds", type=int, default=1500)
    parser.add_argument("--reveal-seconds", type=int, default=720)
    parser.add_argument("--wait-seconds", type=int, default=900, help="per-transaction wait budget")
    parser.add_argument("--rpc-url", default=os.environ.get("GENLAYER_RPC_URL"))
    parser.add_argument("--resume", help="run id from a previous (interrupted) run")
    parser.add_argument("--check-only", action="store_true",
                        help="verify tooling, fixtures and RPC reachability, then stop")
    args = parser.parse_args(argv)

    report = Report()
    report.environment = environment_info("studionet")
    contract = args.address or ""
    base_url = ""
    exit_code = 1
    try:
        state, state_path = load_state(STATE_DIR / "accounts.json", args.resume)
        base_url = args.fixture_base_url and fixture_base_url(args.fixture_base_url) \
            or state.get("fixture_base_url") or fixture_base_url(None)
        state["fixture_base_url"] = base_url
        fixtures = load_fixtures(base_url, verify=not args.skip_fixture_check)
        log(f"fixtures verified at {base_url}")
        if not contract and not args.deploy and not chain_factory:
            raise ChainError("Pass --address of your deployed Sieve contract, or use --deploy.")
        chain = (chain_factory(state) if chain_factory
                 else GenLayerChain(contract or "0x" + "0" * 40, state, args.rpc_url, args.wait_seconds))
        if args.deploy and not chain_factory:
            log("deploying contracts/sieve.py")
            contract = chain.deploy(CONTRACT_PATH.read_text())
            chain.contract = contract
            log(f"deployed at {contract}")
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        (STATE_DIR / "accounts.json").write_text(json.dumps(state["keys"], indent=2))
        info = chain.read("get_info", [])
        report.check("0. Preflight", "contract answers get_info as Sieve", info.get("name") == "Sieve",
                     "Sieve", info.get("name"))
        report.environment["contract_version"] = info.get("version")
        features = list(info.get("features") or [])
        report.check("0. Preflight", "contract is v0.4.x with every new feature",
                     str(info.get("version", "")).startswith("0.4.")
                     and all(f in features for f in REQUIRED_FEATURES),
                     f"0.4.x with {REQUIRED_FEATURES}", f"{info.get('version')} with {features}")
        if args.check_only:
            scenario = Scenario(chain, report, fixtures, state, args.commit_seconds,
                                args.reveal_seconds, state_path)
            scenario.print_funding_plan()
            try:
                page = chain.read("list_tenders", [0, 1])
                count = chain.read("get_tender_count", [])
                standing = chain.read("get_standing", [chain.address("funder")])
                report.check("0. Preflight", "v0.4.0 read API answers (index, count, standing)",
                             "entries" in page and int(count) >= 0 and "tenders_opened" in standing,
                             "list_tenders / get_tender_count / get_standing", "answered")
            except Exception as error:  # noqa: BLE001
                report.check("0. Preflight", "v0.4.0 read API answers (index, count, standing)",
                             False, "answered", f"{type(error).__name__}: {error}")
            log("check-only run finished: tooling, fixtures and contract are reachable")
            return 0 if report.all_passed else 1
        scenario = Scenario(chain, report, fixtures, state, args.commit_seconds, args.reveal_seconds,
                            state_path)
        scenario.run()
        exit_code = 0 if report.all_passed else 1
    except ChainError as error:
        report.fatal = str(error)
        exit_code = 2
    except KeyboardInterrupt:
        report.fatal = "Interrupted. Resume with --resume " + (locals().get("state", {}) or {}).get("run_id", "")
        exit_code = 130
    except Exception:  # noqa: BLE001
        report.fatal = traceback.format_exc()
        exit_code = 2
    finally:
        report.finished = utc_now()
        if report.checks or report.fatal:
            md_path, json_path = write_report(report, REPORT_DIR, contract or "(none)", base_url)
            log(f"report written: {os.path.relpath(md_path)} and {json_path.name}")
        if report.fatal:
            log("ABORTED: " + report.fatal.strip().splitlines()[-1])
        passed = sum(1 for c in report.checks if c.passed)
        log(f"{passed}/{len(report.checks)} checks passed")
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
