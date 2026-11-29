import type { Standing } from '@/chain/types';

/**
 * Reading the on-chain standing counters. These helpers only describe what the counters say.
 * A counter pattern is a signal to look closer, never proof of intent: an honest bidder can miss
 * a reveal window too, and the contract cannot tell the difference.
 */

export type SignalLevel = 'none' | 'low' | 'watch' | 'high';

/** Share of sealed bids that were never revealed, or null when there is too little history. */
export function unrevealedShare(s: Standing, minBids = 4): number | null {
  if (s.bids_received < minBids) return null;
  return s.unrevealed_received / s.bids_received;
}

export interface FunderSignal {
  level: SignalLevel;
  share: number | null;
  headline: string;
  detail: string;
}

/**
 * The crowd-out limit from the README, made visible: a funder who fills a tender with throwaway
 * accounts that never reveal collects those bonds. A high unrevealed share across many sealed bids
 * is the footprint of that pattern.
 */
export function funderSignal(s: Standing): FunderSignal {
  const share = unrevealedShare(s);
  if (s.tenders_opened === 0) {
    return { level: 'none', share: null, headline: 'No history yet', detail: 'This address has not opened a tender on this contract.' };
  }
  if (share === null) {
    return {
      level: 'none',
      share: null,
      headline: 'Too little history to judge',
      detail: `${s.bids_received} sealed ${s.bids_received === 1 ? 'bid' : 'bids'} received so far. A pattern needs at least 4.`,
    };
  }
  const pct = Math.round(share * 100);
  if (share >= 0.5) {
    return {
      level: 'high',
      share,
      headline: `${pct}% of sealed bids were never revealed`,
      detail:
        'Bidders did not reveal most bids sent to this funder, and the funder collected those bonds. That is the footprint of slot crowding with throwaway accounts, but it can also have innocent causes. Read the tenders before you bid.',
    };
  }
  if (share >= 0.3) {
    return {
      level: 'watch',
      share,
      headline: `${pct}% of sealed bids were never revealed`,
      detail: 'More unrevealed bids than usual. Worth a look at this funder’s earlier tenders.',
    };
  }
  return { level: 'low', share, headline: `${pct}% of sealed bids were never revealed`, detail: 'Within the range you would expect from ordinary missed reveals.' };
}

/** Of the bids a bidder kept (did not withdraw), the share they actually revealed. */
export function revealReliability(s: Standing): number | null {
  const kept = s.bids_committed - s.bids_withdrawn;
  if (kept < 2) return null;
  return s.bids_revealed / kept;
}

export function winRate(s: Standing): number | null {
  if (s.bids_revealed < 2) return null;
  return s.bids_won / s.bids_revealed;
}

export function hasAnyHistory(s: Standing): boolean {
  return (
    s.tenders_opened + s.bids_committed + s.bids_received > 0 ||
    s.awarded_wei > 0n ||
    s.forfeited_collected_wei > 0n ||
    s.bonds_forfeited_wei > 0n
  );
}

export const percent = (share: number): string => `${Math.round(share * 100)}%`;
