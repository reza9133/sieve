import { describe, expect, it } from 'vitest';
import type { Standing } from '@/chain/types';
import { funderSignal, hasAnyHistory, percent, revealReliability, unrevealedShare, winRate } from '@/lib/standing';

const base: Standing = {
  owner: '0x' + '1'.repeat(40), tenders_opened: 0, tenders_awarded: 0, tenders_unawarded: 0, tenders_cancelled: 0, bids_received: 0,
  unrevealed_received: 0, disqualified_received: 0, budget_escrowed_wei: 0n, forfeited_collected_wei: 0n, bids_committed: 0,
  bids_withdrawn: 0, bids_revealed: 0, bids_compliant: 0, bids_won: 0, bids_noncompliant: 0, bids_disqualified: 0,
  bids_unrevealed: 0, bids_unscreened: 0, awarded_wei: 0n, bonds_forfeited_wei: 0n,
};
const s = (over: Partial<Standing>): Standing => ({ ...base, ...over });

describe('funderSignal', () => {
  it('says nothing without history and refuses to judge a thin one', () => {
    expect(funderSignal(base).level).toBe('none');
    expect(funderSignal(s({ tenders_opened: 1, bids_received: 3, unrevealed_received: 3 })).level).toBe('none');
    expect(funderSignal(s({ tenders_opened: 1, bids_received: 3, unrevealed_received: 3 })).headline).toMatch(/Too little history/);
  });
  it('uses the 30% and 50% thresholds from at least 4 sealed bids', () => {
    const at = (unrevealed: number, received = 10) => funderSignal(s({ tenders_opened: 2, bids_received: received, unrevealed_received: unrevealed })).level;
    expect(at(0)).toBe('low');
    expect(at(2)).toBe('low');
    expect(at(3)).toBe('watch');
    expect(at(4)).toBe('watch');
    expect(at(5)).toBe('high');
    expect(at(10)).toBe('high');
    expect(at(2, 4)).toBe('high');
    expect(at(1, 4)).toBe('low');
  });
  it('words a high signal as a footprint that can have innocent causes, not as an accusation', () => {
    const signal = funderSignal(s({ tenders_opened: 2, bids_received: 4, unrevealed_received: 3 }));
    expect(signal.headline).toBe('75% of sealed bids were never revealed');
    expect(signal.detail).toMatch(/innocent causes/);
    expect(signal.detail).not.toMatch(/fraud|scam|steal/i);
  });
});

describe('bidder helpers and formatting', () => {
  it('reveal reliability counts only bids the bidder kept', () => {
    expect(revealReliability(s({ bids_committed: 1, bids_revealed: 1 }))).toBeNull();
    expect(revealReliability(s({ bids_committed: 5, bids_withdrawn: 1, bids_revealed: 2 }))).toBe(0.5);
    expect(revealReliability(s({ bids_committed: 3, bids_withdrawn: 3 }))).toBeNull();
  });
  it('win rate needs two revealed bids', () => {
    expect(winRate(s({ bids_revealed: 1, bids_won: 1 }))).toBeNull();
    expect(winRate(s({ bids_revealed: 4, bids_won: 1 }))).toBe(0.25);
  });
  it('detects any history, including money-only', () => {
    expect(hasAnyHistory(base)).toBe(false);
    expect(hasAnyHistory(s({ bids_committed: 1 }))).toBe(true);
    expect(hasAnyHistory(s({ awarded_wei: 1n }))).toBe(true);
    expect(hasAnyHistory(s({ bonds_forfeited_wei: 1n }))).toBe(true);
  });
  it('rounds shares to whole percent', () => {
    expect(percent(0.746)).toBe('75%');
    expect(unrevealedShare(s({ bids_received: 4, unrevealed_received: 1 }))).toBe(0.25);
    expect(unrevealedShare(s({ bids_received: 3, unrevealed_received: 3 }))).toBeNull();
  });
});
