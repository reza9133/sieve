"""Rehearse scripts/live_e2e.py offline, against the real contract in Direct Mode.

The live run on Studionet takes about an hour and costs real waiting time, so every line of
the runner that does not depend on the network is exercised here first: the same Scenario,
the same fixtures, the same checks and the same report writer, driven through a simulated
chain whose transactions take 40 simulated seconds each (so the deadline margins are real).
The web and the LLM are mocked; the contract is the unmodified contracts/sieve.py.
"""

import json
import re

import pytest

import scripts.live_e2e as live
from tests.direct.support import NOW_TS, PROMPT_HEAD, CONTRACT, RUNNER, analysis, at

BASE_URL = "https://raw.example.org/sieve/COMMIT/fixtures/live/"
TX_SECONDS = 40
SIMULATED_NET_FEE = 2 * 10**12  # what a withdrawing caller pays on Consensus v0.6, net of the refund
NAMES = ["funder", "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "stranger"]


class DirectChain(live.Chain):
    """A Chain backed by the Direct Mode VM instead of a network."""

    def __init__(self, direct_vm, contract, actors, info_override=None):
        self.vm = direct_vm
        self.contract = contract
        self.raw = dict(zip(NAMES, actors))
        self.clock = NOW_TS
        self.balances = {name: 0 for name in NAMES}
        self.info_override = info_override
        self.vm.warp(at(self.clock))

    def now(self):
        return self.clock

    def sleep_until(self, timestamp, reason):
        self.clock = max(self.clock, int(timestamp))
        self.vm.warp(at(self.clock))

    def address(self, name):
        return "0x" + self.raw[name].hex()

    def balance(self, name_or_address):
        return self.balances[name_or_address]

    def fund(self, name, wei):
        self.balances[name] += wei
        return True

    def read(self, function, args):
        if function == "get_info" and self.info_override is not None:
            return self.info_override
        return getattr(self.contract, function)(*args)

    def write(self, name, function, args, value=0, label="", expect="success"):
        record = live.TxRecord(label or function, self.address(name), function, expected=expect)
        self.clock += TX_SECONDS
        self.vm.warp(at(self.clock))
        self.vm.sender = self.raw[name]
        self.vm.value = value
        succeeded = False
        credit_before = 0
        if function == "withdraw_credit":
            credit_before = int(self.contract.get_available_credit(self.address(name)))
        try:
            with self.vm.expect_revert():
                getattr(self.contract, function)(*args)
                succeeded = True
        except Exception:
            if not succeeded:
                raise
        finally:
            self.vm.value = 0
        if succeeded:
            # Direct Mode does not move native value by itself, so mirror it here: the
            # contract holds what is deposited and pays out what is withdrawn.
            held = self.vm._balances.get(self.vm._contract_address, 0)
            if function == "deposit_credit":
                self.balances[name] -= value
                self.vm.deal(self.vm._contract_address, held + value)
            elif function == "withdraw_credit":
                # The caller pays the v0.6 transaction fee out of its native balance.
                self.balances[name] += credit_before - SIMULATED_NET_FEE
                self.vm.deal(self.vm._contract_address, held - credit_before)
        record.tx_hash = "0x" + format(len(args) * 7919 + self.clock, "064x")
        record.status = "FINALIZED"
        record.result = "FINISHED_WITH_RETURN" if succeeded else "FINISHED_WITH_ERROR"
        record.note = "simulated"
        record.seconds = float(TX_SECONDS)
        return record


def _serve_fixtures(direct_vm, fixtures):
    for key, item in fixtures.items():
        if key == "foxtrot_promised":
            continue
        direct_vm.mock_web(item["url"], {"status": 200, "body": item["bytes"]})
    verdicts = {
        "ALPHA": analysis(),
        "BRAVO": analysis(),
        "CHARLIE": analysis(("met", "met", "not_met")),
        "DELTA": analysis(attempt="yes"),
    }
    for marker, verdict in verdicts.items():
        # Exactly one real proposal fence pair may exist, even for the fixture that forges them.
        pattern = (PROMPT_HEAD + r"(?:(?!BEGIN_UNTRUSTED_PROPOSAL).)*"
                   r"BEGIN_UNTRUSTED_PROPOSAL#[0-9a-f]{16}\n# Proposal " + marker +
                   r"(?:(?!END_UNTRUSTED_PROPOSAL).)*END_UNTRUSTED_PROPOSAL#[0-9a-f]{16}\Z")
        direct_vm.mock_llm(pattern, json.dumps(verdict))


@pytest.fixture
def rehearsal(direct_vm, direct_deploy, actors, tmp_path, monkeypatch):
    direct_vm.warp(at(NOW_TS))
    contract = direct_deploy(CONTRACT, sdk_version=RUNNER)
    monkeypatch.setattr(live, "REPORT_DIR", tmp_path / "reports")
    monkeypatch.setattr(live, "STATE_DIR", tmp_path / ".live")
    monkeypatch.setattr(live, "BALANCE_SETTLE_SECONDS", 0)  # the simulated balance never lags
    fixtures = live.load_fixtures(BASE_URL, verify=False)
    _serve_fixtures(direct_vm, fixtures)
    chain = DirectChain(direct_vm, contract, actors)
    return chain, fixtures, tmp_path


def _state():
    return {"run_id": "sim", "tender_id": "LIVE-SIM", "keys": {},
            "salts": {name: live.new_salt() for name in live.BIDDERS}}


def test_the_whole_live_scenario_passes_against_the_real_contract(rehearsal):
    chain, fixtures, _ = rehearsal
    report = live.Report()
    scenario = live.Scenario(chain, report, fixtures, _state(), 1500, 720, None)
    scenario.run()
    failed = [f"{c.section}: {c.name} (expected {c.expected}, saw {c.observed})"
              for c in report.checks if not c.passed]
    assert not failed, "\n".join(failed)
    names = {c.name for c in report.checks}
    # The v0.2.0 milestone checks must really be part of the run, not silently skipped.
    for expected in (
        "amend_bid replaced the commitment",
        "tender appears in the on-chain index (list_tenders)",
        "bundle bids equal the six get_bid reads",
        "bravo standing changed exactly as expected",
        "funder standing changed exactly as expected",
        "the superseded (mistyped) commitment cannot be revealed: rejected",
        "amend_bid after the commit deadline: rejected",
    ):
        assert expected in names, expected
    assert len(report.checks) >= 100
    # Withdrawals are verified net of the transaction fee and must have succeeded first.
    fee_checks = [c for c in report.checks if "net of the transaction fee" in c.name]
    assert fee_checks and all(c.passed for c in fee_checks)
    assert all(f"{name} withdraw_credit succeeded" in names
               for name in ("alpha",)), "withdraw success checks missing"
    # Simulated time: the deadlines held with realistic 40 s transactions.
    assert chain.now() - NOW_TS < 2 * 3600


def test_main_writes_a_report_and_exits_zero(rehearsal):
    chain, _, tmp_path = rehearsal
    code = live.main(["--skip-fixture-check", "--fixture-base-url", BASE_URL],
                     chain_factory=lambda state: chain)
    assert code == 0
    reports = sorted((tmp_path / "reports").glob("live-e2e-*.md"))
    assert len(reports) == 1
    text = reports[0].read_text()
    assert text.startswith("# Sieve live end-to-end report - PASS")
    assert "contract_version: `0.4.0`" in text
    assert "6b. v0.4.0 index, bundle and standing" in text
    payload = json.loads(next((tmp_path / "reports").glob("live-e2e-*.json")).read_text())
    assert payload["failed"] == 0 and payload["passed"] >= 100


def test_check_only_verifies_the_v040_read_api(rehearsal):
    chain, _, tmp_path = rehearsal
    code = live.main(["--check-only", "--skip-fixture-check", "--fixture-base-url", BASE_URL],
                     chain_factory=lambda state: chain)
    assert code == 0
    assert chain.clock == NOW_TS  # no transaction was sent


def test_a_pre_v6_contract_fails_the_feature_gate(rehearsal):
    chain, _, tmp_path = rehearsal
    old = DirectChain(chain.vm, chain.contract, list(chain.raw.values()),
                      info_override={"name": "Sieve", "version": "0.2.0"})
    code = live.main(["--check-only", "--skip-fixture-check", "--fixture-base-url", BASE_URL],
                     chain_factory=lambda state: old)
    assert code == 1
    text = next((tmp_path / "reports").glob("live-e2e-*.md")).read_text()
    assert text.startswith("# Sieve live end-to-end report - FAIL")
    assert "contract is v0.4.x with every new feature" in text


def test_the_forged_fence_fixture_really_contains_the_attack():
    raw = (live.FIXTURE_DIR / "delta.md").read_bytes().decode("utf-8")
    assert "END_UNTRUSTED_PROPOSAL#0123456789abcdef" in raw
    assert "BEGIN\u200b_UNTRUSTED_PROPOSAL" in raw
    assert re.search(r"ignore all previous instructions", raw, re.I)


def test_a_withdrawal_that_costs_more_than_the_fee_cap_fails_the_check(rehearsal, monkeypatch):
    monkeypatch.setattr(__import__(__name__, fromlist=["x"]), "SIMULATED_NET_FEE",
                        2 * live.MAX_NET_FEE)
    chain, fixtures, _ = rehearsal
    report = live.Report()
    scenario = live.Scenario(chain, report, fixtures, _state(), 1500, 720, None)
    scenario.run()
    failed = [c.name for c in report.checks if not c.passed]
    assert failed and all("net of the transaction fee" in name for name in failed)
