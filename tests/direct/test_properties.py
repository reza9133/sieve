"""Seeded stateful fuzzing: random hostile call sequences must never break the books."""

import random

import pytest

from tests.direct.support import (
    BOND, BUDGET, COMMIT_BY, NOW_TS, REVEAL_BY, REVIEW_BY, Spec, addr, at, check_books,
    credit, deploy, deposit, open_tender, serve,
)

SEEDS = list(range(12))
STEPS = 130
COVERAGE = {"runs": 0, "amend": 0, "commit": 0, "finalize": 0, "reveal": 0, "review": 0}


def _try(direct_vm, call):
    """Run a call that may legitimately revert; return True when it succeeded.

    Reverts are absorbed by expect_revert. Any other exception escaping the call
    is a genuine bug and is re-raised instead of being swallowed.
    """
    succeeded = False

    def wrapped():
        nonlocal succeeded
        call()
        succeeded = True

    try:
        with direct_vm.expect_revert():
            wrapped()
    except Exception:
        if not succeeded:
            raise
    return succeeded


def _check_v020_invariants(contract, everyone, tenders):
    """Standing counters, the tender index and the bundle read must agree with the base views."""
    assert contract.get_tender_count() == len(tenders)
    listed = contract.list_tenders(0, 20)
    assert listed["total"] == len(tenders) and not listed["has_more"]
    assert {(e["funder"].lower(), e["tender_id"]) for e in listed["entries"]} == {
        (addr(funder), tid) for funder, tid in tenders
    }
    for funder, tid in tenders:
        bundle = contract.get_tender_bundle(addr(funder), tid)
        assert bundle["tender"] == contract.get_tender(addr(funder), tid)
        assert bundle["ranking"] == contract.get_ranking(addr(funder), tid)["entries"]
        assert len(bundle["bids"]) == bundle["tender"]["bid_count"]
    for who in everyone:
        r = contract.get_standing(addr(who))
        assert r["bids_won"] <= r["bids_compliant"] <= r["bids_revealed"] <= r["bids_committed"]
        assert r["bids_revealed"] + r["bids_withdrawn"] + r["bids_unrevealed"] <= r["bids_committed"] + 0
        assert r["bids_noncompliant"] + r["bids_compliant"] + r["bids_disqualified"] \
            + r["bids_unscreened"] <= r["bids_revealed"]
        assert r["tenders_awarded"] + r["tenders_unawarded"] + r["tenders_cancelled"] <= r["tenders_opened"]
        assert r["unrevealed_received"] + r["disqualified_received"] <= r["bids_received"]
        assert r["awarded_wei"] <= r["bids_won"] * BUDGET


@pytest.mark.parametrize("seed", SEEDS)
def test_random_call_sequences_conserve_value_and_keep_books_consistent(
    direct_vm, direct_deploy, actors, seed
):
    """Hostile random sequences, with the clock walking through every protocol phase.

    Bidders are pre-funded and actions are weighted so that commits, amendments, reveals,
    screenings and finalizations all really happen (the guard test at the bottom of this
    file fails if any of them never succeeds). Wrong-salt reveals, rival screening and
    out-of-phase calls are mixed in and must revert without moving a single wei.
    """
    rng = random.Random(seed)
    contract = deploy(direct_vm, direct_deploy)
    funders = actors[:2]
    bidders = actors[2:8]
    everyone = actors[:10]
    tenders = [(funders[0], "F0"), (funders[1], "F1")]
    for funder, tid in tenders:
        open_tender(contract, direct_vm, funder, tid, max_bids=4)
    deposited = 2 * BUDGET
    withdrawn = 0
    for who in bidders:
        deposit(contract, direct_vm, who, 3 * BOND)
        deposited += 3 * BOND
    specs = {}
    for who in bidders:
        for _, tid in tenders:
            specs[(who, tid)] = Spec(
                f"s{bidders.index(who)}{tid.lower()}", who,
                rng.choice([10**15, 2 * 10**15, 3 * 10**15, 1, BUDGET]),
                verdict=rng.choice(["compliant", "compliant", "noncompliant", "injection", "unclear"]),
            )
    serve(direct_vm, list(specs.values()))
    marks = [NOW_TS + 60, COMMIT_BY - 1, COMMIT_BY, REVEAL_BY - 1, REVEAL_BY, REVEAL_BY + 600,
             REVIEW_BY - 1, REVIEW_BY, REVIEW_BY + 100]
    phase_actions = {
        "commit": ["commit"] * 6 + ["amend"] * 3 + ["withdraw_bid", "deposit", "bad_reveal",
                                                     "rival_review", "cancel", "finalize"],
        "reveal": ["reveal"] * 8 + ["bad_reveal"] * 2 + ["commit", "amend", "finalize", "review"],
        "review": ["review"] * 8 + ["rival_review"] * 2 + ["reveal", "finalize", "withdraw_credit",
                                                           "serve"],
        "end": ["finalize"] * 4 + ["review"] * 2 + ["withdraw_credit"] * 2 + ["cancel", "serve"],
    }
    phase_of = ["commit", "commit", "reveal", "reveal", "review", "review", "review", "end", "end"]

    for step in range(STEPS):
        # Walk the clock through every protocol phase, with some jitter between steps.
        position = min(len(marks) - 1, int((step + rng.random() * 4) * len(marks) / STEPS))
        clock = max(NOW_TS + 1, marks[position])
        direct_vm.warp(at(clock))
        funder, tid = rng.choice(tenders)
        who = rng.choice(bidders)
        spec = specs[(who, tid)]
        action = rng.choice(phase_actions[phase_of[position]])
        direct_vm.sender = who
        if action == "deposit":
            amount = rng.choice([BOND, 2 * BOND, 5])
            deposit(contract, direct_vm, who, amount)
            deposited += amount
        elif action == "commit":
            if _try(direct_vm, lambda: contract.commit_bid(addr(funder), tid, spec.seal(funder, tid))):
                COVERAGE["commit"] += 1
        elif action == "amend":
            variant = Spec(f"v{rng.random()}", who, spec.price, url=spec.url,
                           committed_hash=spec.committed_hash)
            if _try(direct_vm, lambda: contract.amend_bid(addr(funder), tid, variant.seal(funder, tid))):
                COVERAGE["amend"] += 1
                # The old reveal package is dead; keep the spec in sync with what is sealed.
                specs[(who, tid)] = spec = Spec(
                    spec.name, who, spec.price, verdict=spec.verdict, content=spec.content,
                    salt=variant.salt, url=spec.url, committed_hash=spec.committed_hash,
                )
                serve(direct_vm, [spec])
                _try(direct_vm, lambda: contract.amend_bid(
                    addr(funder), tid, spec.seal(funder, tid)))
        elif action == "reveal":
            if _try(direct_vm, lambda: contract.reveal_bid(
                    addr(funder), tid, spec.price, spec.url, spec.committed_hash, spec.salt)):
                COVERAGE["reveal"] += 1
        elif action == "bad_reveal":
            _try(direct_vm, lambda: contract.reveal_bid(
                addr(funder), tid, max(1, spec.price - 1), spec.url, spec.committed_hash, spec.salt))
        elif action == "withdraw_bid":
            _try(direct_vm, lambda: contract.withdraw_bid(addr(funder), tid))
        elif action == "review":
            direct_vm.sender = rng.choice([funder, who])
            if _try(direct_vm, lambda: contract.review_bid(addr(funder), tid, addr(who))):
                COVERAGE["review"] += 1
        elif action == "rival_review":
            rival = rng.choice([b for b in bidders if b != who])
            direct_vm.sender = rival
            assert not _try(direct_vm, lambda: contract.review_bid(addr(funder), tid, addr(who)))
        elif action == "finalize":
            direct_vm.sender = rng.choice(everyone)
            if _try(direct_vm, lambda: contract.finalize_tender(addr(funder), tid)):
                COVERAGE["finalize"] += 1
        elif action == "withdraw_credit":
            owner = rng.choice(everyone)
            before = credit(contract, owner)
            direct_vm.sender = owner
            if _try(direct_vm, lambda: contract.withdraw_credit()):
                withdrawn += before
        elif action == "cancel":
            direct_vm.sender = funder
            _try(direct_vm, lambda: contract.cancel_tender(tid))
        elif action == "serve":
            serve(direct_vm, list(specs.values()))
        accounting = check_books(contract, everyone, tenders)
        assert accounting["accounted_liabilities"] == deposited - withdrawn, (
            f"value must be conserved (seed {seed}, step {step}, action {action})"
        )
        if step % 4 == 0 or step == STEPS - 1:
            _check_v020_invariants(contract, everyone, tenders)
    COVERAGE["runs"] += 1


def test_zz_the_fuzzer_actually_exercised_every_state_changing_path():
    """Guards against a fuzzer that silently reverts everything and proves nothing."""
    if COVERAGE["runs"] < len(SEEDS):  # a subset of seeds was selected with -k
        return
    for name in ("amend", "commit", "reveal", "review", "finalize"):
        assert COVERAGE[name] >= 5, f"fuzzer rarely or never succeeded at {name}: {COVERAGE}"
