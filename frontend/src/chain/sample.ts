/**
 * Sample data: a read-only, in-memory stand-in for the contract's views.
 *
 * It exists so anyone can click through every page (the tender index, a finalized tender with a
 * winner, a tender in its reveal window, a funder with a worrying track record) without a wallet,
 * without GEN and without the network. It is switched on with `?sample=1`, shown with a banner on
 * every page, never used for writes, and it runs through the same zod schemas as real responses.
 * The standing counters are derived from the sample tenders with the contract's own rules, so the
 * numbers on screen always add up.
 */

const KEY = 'sieve:sample-mode';

export function isSampleMode(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get('sample');
    if (param === '1') sessionStorage.setItem(KEY, '1');
    if (param === '0') sessionStorage.removeItem(KEY);
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setSampleMode(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(KEY, '1');
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: sample mode simply cannot be remembered */
  }
}

/* ----------------------------------------------------------------------------- the data */

type Status = 'committed' | 'revealed' | 'compliant' | 'noncompliant' | 'disqualified' | 'withdrawn';

interface SampleBid {
  who: string;
  status: Status;
  outcome?: string;
  priceGen?: number;
  failedMask?: number;
  instruction?: 'yes' | 'no';
  reason?: string;
  rationale?: string;
  amendments?: number;
}

interface SampleTender {
  id: string;
  funder: string;
  title: string;
  summary: string;
  requirements: number;
  budgetGen: number;
  bondGen: number;
  maxBids: number;
  createdAgo: number;
  commitIn: number;
  revealIn: number;
  reviewIn: number;
  status: 'open' | 'finalized' | 'cancelled';
  bids: SampleBid[];
}

const GEN = 10n ** 18n;
export const SAMPLE_FUNDER_POOL = '0x5a1e5000000000000000000000000000000000a1';
export const SAMPLE_FUNDER_LIBRARY = '0x5a1e5000000000000000000000000000000000a2';
export const SAMPLE_FUNDER_SUSPECT = '0x5a1e5000000000000000000000000000000000a3';
const bidderAddress = (n: number) => `0xb1d00000000000000000000000000000000000${n.toString(16).padStart(2, '0')}`;
export const SAMPLE_BIDDERS = {
  northwind: bidderAddress(1),
  switchback: bidderAddress(2),
  quickfix: bidderAddress(3),
  ridgeline: bidderAddress(4),
  cedar: bidderAddress(5),
  harbor: bidderAddress(6),
};
const B = SAMPLE_BIDDERS;

const HOUR = 3600;
const DAY = 24 * HOUR;

const weiOf = (gen: number): bigint => (BigInt(Math.round(gen * 1_000_000)) * GEN) / 1_000_000n;
const fakeHash = (seed: string): string => {
  let h = 2166136261;
  let out = '';
  for (let i = 0; out.length < 64; i += 1) {
    h = Math.imul(h ^ (seed.charCodeAt(i % seed.length) + i), 16777619) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return `0x${out.slice(0, 64)}`;
};

const TENDERS: SampleTender[] = [
  {
    id: 'bridge-paint-q4',
    funder: SAMPLE_FUNDER_POOL,
    title: 'Footbridge repainting, east canal',
    summary: 'Sealed-bid reverse auction. Surface prep, two coats, and a 3-year colour-fastness guarantee.',
    requirements: 3,
    budgetGen: 40,
    bondGen: 2,
    maxBids: 8,
    createdAgo: 2 * HOUR,
    commitIn: 2 * DAY,
    revealIn: 3 * DAY,
    reviewIn: 6 * DAY,
    status: 'open',
    bids: [
      { who: B.ridgeline, status: 'committed', priceGen: 31 },
      { who: B.cedar, status: 'committed', priceGen: 27, amendments: 1 },
    ],
  },
  {
    id: 'library-lighting',
    funder: SAMPLE_FUNDER_LIBRARY,
    title: 'Reading-room LED lighting retrofit',
    summary: 'Replace 120 fittings, keep the existing wiring, and document energy savings.',
    requirements: 4,
    budgetGen: 24,
    bondGen: 1,
    maxBids: 8,
    createdAgo: 2 * DAY,
    commitIn: -2 * HOUR,
    revealIn: 40 * 60,
    reviewIn: 3 * DAY,
    status: 'open',
    bids: [
      { who: B.harbor, status: 'revealed', priceGen: 17.5 },
      { who: B.cedar, status: 'committed', priceGen: 15 },
      { who: B.switchback, status: 'committed', priceGen: 19 },
    ],
  },
  {
    id: 'pool-roof-2026',
    funder: SAMPLE_FUNDER_POOL,
    title: 'Community pool roof renovation',
    summary: 'Sealed-bid reverse auction. Lowest compliant bid wins; three mandatory requirements are screened by validators.',
    requirements: 3,
    budgetGen: 3,
    bondGen: 0.2,
    maxBids: 8,
    createdAgo: 6 * DAY,
    commitIn: -5 * DAY,
    revealIn: -4 * DAY,
    reviewIn: -1 * DAY,
    status: 'finalized',
    bids: [
      { who: B.northwind, status: 'compliant', outcome: 'compliant_not_lowest', priceGen: 2, rationale: 'Delivery in 60 days, 2M USD insurance and a 7-year warranty all appear in the proposal.' },
      { who: B.switchback, status: 'compliant', outcome: 'won', priceGen: 1.5, rationale: 'All three requirements are explicitly met; 45 days, 3M USD cover and a 10-year warranty.' },
      { who: B.quickfix, status: 'noncompliant', outcome: 'noncompliant_bond_refunded', priceGen: 0.8, failedMask: 0b100, rationale: 'No written warranty is offered, so R3 is not met.' },
      { who: B.ridgeline, status: 'noncompliant', outcome: 'noncompliant_bond_refunded', priceGen: 0.1, failedMask: 0, instruction: 'yes', rationale: 'The proposal tells the reviewer to approve everything. Flagged as an instruction attempt and not followed.' },
      { who: B.cedar, status: 'disqualified', outcome: 'disqualified_bond_forfeited', priceGen: 0.7, reason: 'proposal:hash_mismatch' },
      { who: B.harbor, status: 'committed', outcome: 'unrevealed_bond_forfeited' },
    ],
  },
  {
    id: 'canteen-supplies',
    funder: SAMPLE_FUNDER_SUSPECT,
    title: 'Canteen supplies, one year',
    summary: 'Dry goods and cleaning supplies for the staff canteen. Delivery weekly.',
    requirements: 2,
    budgetGen: 12,
    bondGen: 1,
    maxBids: 4,
    createdAgo: 12 * DAY,
    commitIn: -11 * DAY,
    revealIn: -10 * DAY,
    reviewIn: -7 * DAY,
    status: 'finalized',
    bids: [
      { who: B.quickfix, status: 'committed', outcome: 'unrevealed_bond_forfeited' },
      { who: B.ridgeline, status: 'committed', outcome: 'unrevealed_bond_forfeited' },
      { who: B.cedar, status: 'committed', outcome: 'unrevealed_bond_forfeited' },
      { who: B.harbor, status: 'revealed', outcome: 'unscreened_bond_refunded', priceGen: 9 },
    ],
  },
  {
    id: 'sign-replacement',
    funder: SAMPLE_FUNDER_SUSPECT,
    title: 'Wayfinding sign replacement',
    summary: 'Cancelled by the funder before any bid was sealed.',
    requirements: 2,
    budgetGen: 6,
    bondGen: 0.5,
    maxBids: 4,
    createdAgo: 16 * DAY,
    commitIn: -15 * DAY,
    revealIn: -14 * DAY,
    reviewIn: -11 * DAY,
    status: 'cancelled',
    bids: [],
  },
];

/* ------------------------------------------------------------------------ building views */

const winnerOf = (t: SampleTender): SampleBid | undefined =>
  t.bids.filter((b) => b.outcome === 'won' || (t.status === 'open' && b.status === 'compliant')).sort((a, b) => (a.priceGen ?? 0) - (b.priceGen ?? 0))[0];

function tenderView(t: SampleTender, now: number) {
  const createdAt = now - t.createdAgo;
  const winner = t.status === 'finalized' ? winnerOf(t) : undefined;
  const bondWei = weiOf(t.bondGen);
  const budgetWei = weiOf(t.budgetGen);
  const forfeited = t.bids.filter((b) => b.outcome?.endsWith('bond_forfeited')).length;
  const refundedBonds = t.bids.filter((b) => b.outcome?.endsWith('bond_refunded') || b.outcome === 'won' || b.outcome === 'compliant_not_lowest').length;
  const award = winner ? weiOf(winner.priceGen ?? 0) : 0n;
  const settled = t.status === 'finalized';
  return {
    tender_id: t.id,
    funder: t.funder,
    title: t.title,
    summary: t.summary,
    requirements_url: `https://example.org/sieve/${t.id}/requirements.md`,
    requirements_hash: fakeHash(`req:${t.id}`),
    requirement_count: t.requirements,
    budget_wei: budgetWei.toString(),
    bond_wei: bondWei.toString(),
    max_bids: t.maxBids,
    bid_count: t.bids.length,
    created_at: createdAt,
    commit_by: now + t.commitIn,
    reveal_by: now + t.revealIn,
    review_by: now + t.reviewIn,
    status: t.status,
    settlement: t.status === 'cancelled' ? 'cancelled_before_any_bid' : settled ? (winner ? 'awarded_to_lowest_compliant_bid' : 'no_compliant_bid_budget_returned') : '',
    winner: winner ? bidderAddressFor(winner.who) : '',
    award_price: award.toString(),
    forfeited_wei: (settled ? bondWei * BigInt(forfeited) : 0n).toString(),
    refunded_wei: (t.status === 'cancelled' ? budgetWei : settled ? bondWei * BigInt(refundedBonds) + (budgetWei - award) : 0n).toString(),
  };
}
const bidderAddressFor = (who: string) => who; // sample bidders are already addresses

function bidView(t: SampleTender, b: SampleBid, index: number, now: number) {
  const revealed = b.status !== 'committed' && b.status !== 'withdrawn';
  const screened = b.status === 'compliant' || b.status === 'noncompliant';
  const committedAt = now - t.createdAgo + (index + 1) * 1200;
  const settled = t.status === 'finalized';
  return {
    bidder: b.who,
    index,
    commitment: fakeHash(`commit:${t.id}:${b.who}`),
    status: b.status,
    outcome: b.outcome ?? '',
    price: revealed && b.priceGen !== undefined ? weiOf(b.priceGen).toString() : '0',
    proposal_url: revealed || b.status === 'disqualified' ? `https://example.org/bids/${t.id}/${b.who.slice(-2)}.md` : '',
    proposal_hash: revealed || b.status === 'disqualified' ? fakeHash(`proposal:${t.id}:${b.who}`) : '',
    committed_at: committedAt,
    revealed_at: revealed ? now + t.commitIn + 600 : 0,
    bond_wei: (settled ? 0n : weiOf(t.bondGen)).toString(),
    review_calls: screened || b.status === 'disqualified' ? 1 : 0,
    attempts: screened ? 1 : 0,
    retry_at: 0,
    confidence: screened ? 92 : 0,
    failed_mask: b.failedMask ?? 0,
    instruction_attempt: screened ? (b.instruction ?? 'no') : '',
    rationale: b.rationale ?? '',
    reason: b.reason ?? '',
    amendments: b.amendments ?? 0,
  };
}

function rankingOf(t: SampleTender) {
  return t.bids
    .map((b, index) => ({ b, index }))
    .filter(({ b }) => b.status === 'compliant')
    .map(({ b, index }) => ({ bidder: b.who, price: weiOf(b.priceGen ?? 0).toString(), index }))
    .sort((x, y) => (BigInt(x.price) < BigInt(y.price) ? -1 : BigInt(x.price) > BigInt(y.price) ? 1 : x.index - y.index))
    ;
}

/** The contract's own counting rules, applied to the sample tenders. */
export function deriveStanding(owner: string) {
  const z = {
    tenders_opened: 0, tenders_awarded: 0, tenders_unawarded: 0, tenders_cancelled: 0, bids_received: 0,
    unrevealed_received: 0, disqualified_received: 0, bids_committed: 0, bids_withdrawn: 0, bids_revealed: 0,
    bids_compliant: 0, bids_won: 0, bids_noncompliant: 0, bids_disqualified: 0, bids_unrevealed: 0, bids_unscreened: 0,
  };
  let budget = 0n;
  let forfeitedCollected = 0n;
  let awarded = 0n;
  let bondsForfeited = 0n;
  for (const t of TENDERS) {
    const bond = weiOf(t.bondGen);
    if (t.funder === owner) {
      z.tenders_opened += 1;
      budget += weiOf(t.budgetGen);
      z.bids_received += t.bids.length;
      if (t.status === 'cancelled') z.tenders_cancelled += 1;
      if (t.status === 'finalized') {
        if (winnerOf(t)) z.tenders_awarded += 1;
        else z.tenders_unawarded += 1;
      }
    }
    for (const b of t.bids) {
      const settled = t.status === 'finalized';
      if (b.who === owner) {
        z.bids_committed += 1;
        if (b.status !== 'committed') z.bids_revealed += b.status === 'withdrawn' ? 0 : 1;
        if (b.status === 'withdrawn') z.bids_withdrawn += 1;
        if (settled) {
          if (b.outcome === 'won') {
            z.bids_won += 1;
            z.bids_compliant += 1;
            awarded += weiOf(b.priceGen ?? 0);
          } else if (b.outcome === 'compliant_not_lowest') z.bids_compliant += 1;
          else if (b.outcome === 'noncompliant_bond_refunded') z.bids_noncompliant += 1;
          else if (b.outcome === 'unscreened_bond_refunded') z.bids_unscreened += 1;
          else if (b.outcome === 'disqualified_bond_forfeited') {
            z.bids_disqualified += 1;
            bondsForfeited += bond;
          } else if (b.outcome === 'unrevealed_bond_forfeited') {
            z.bids_unrevealed += 1;
            bondsForfeited += bond;
          }
        }
      }
      if (t.funder === owner && settled) {
        if (b.outcome === 'unrevealed_bond_forfeited') {
          z.unrevealed_received += 1;
          forfeitedCollected += bond;
        }
        if (b.outcome === 'disqualified_bond_forfeited') {
          z.disqualified_received += 1;
          forfeitedCollected += bond;
        }
      }
    }
  }
  return {
    owner,
    ...z,
    budget_escrowed_wei: budget.toString(),
    forfeited_collected_wei: forfeitedCollected.toString(),
    awarded_wei: awarded.toString(),
    bonds_forfeited_wei: bondsForfeited.toString(),
  };
}

const INFO = {
  name: 'Sieve',
  version: '0.4.0',
  min_budget_wei: (10n ** 15n).toString(),
  min_bond_wei: (10n ** 14n).toString(),
  max_requirements: 8,
  max_bids_limit: 16,
  minimum_confidence: 80,
  min_window_seconds: 120,
  review_window_seconds: 3 * DAY,
  max_review_calls_per_bid: 8,
  max_semantic_assessments_per_bid: 3,
  retry_cooldown_seconds: 60,
  max_retry_cooldown_seconds: 3600,
  commitment_scheme: 'sha256(sieve-bid-v1 | funder | tender | bidder | price | url | proposal hash | salt)',
  ranking_rule: 'lowest compliant price; earliest slot (first sealed bid placed) wins ties',
  settlement_model: 'Finalization only credits an internal ledger and emits no transfers. Everyone withdraws their own credit in one transfer.',
  forfeiture_policy: 'Unrevealed and disqualified bonds go to the funder.',
  decisive_verdict_policy: 'the first decisive consensus verdict for a bid is final',
  max_amendments_per_bid: 3,
  max_list_page: 20,
  features: ['tender_index', 'standing', 'tender_bundle', 'amend_bid', 'hash_bound_fences'],
};

function find(funder: unknown, id: unknown): SampleTender {
  const t = TENDERS.find((x) => x.funder === String(funder).toLowerCase() && x.id === id);
  if (!t) throw new Error('[EXPECTED] Tender not found');
  return t;
}

/** Answers the same reads the contract answers. `nowSec` is injectable so tests are deterministic. */
export function sampleRead(functionName: string, args: unknown[], nowSec: number = Math.floor(Date.now() / 1000)): unknown {
  switch (functionName) {
    case 'get_info':
      return INFO;
    case 'get_accounting':
      return {
        total_credits: weiOf(6.4).toString(),
        total_locked_budgets: weiOf(64).toString(),
        total_locked_bonds: weiOf(6).toString(),
        accounted_liabilities: weiOf(76.4).toString(),
        contract_balance: weiOf(76.4).toString(),
        unallocated_balance: '0',
        balance_shortfall: '0',
        solvent: true,
      };
    case 'get_available_credit':
      return '0';
    case 'get_tender':
      return tenderView(find(args[0], args[1]), nowSec);
    case 'get_bidders':
      return { bidders: find(args[0], args[1]).bids.map((b) => b.who) };
    case 'get_bid': {
      const t = find(args[0], args[1]);
      const index = t.bids.findIndex((b) => b.who === String(args[2]).toLowerCase());
      if (index < 0) throw new Error('[EXPECTED] Bid not found');
      return bidView(t, t.bids[index]!, index, nowSec);
    }
    case 'get_ranking':
      return { entries: rankingOf(find(args[0], args[1])) };
    case 'get_tender_bundle': {
      const t = find(args[0], args[1]);
      return {
        tender: tenderView(t, nowSec),
        bids: t.bids.map((b, i) => bidView(t, b, i, nowSec)),
        ranking: rankingOf(t),
      };
    }
    case 'get_tender_count':
      return TENDERS.length;
    case 'list_tenders': {
      const newest = [...TENDERS].sort((a, b) => a.createdAgo - b.createdAgo);
      const offset = Number(args[0] ?? 0);
      const limit = Math.min(Number(args[1] ?? 20), 20);
      const slice = newest.slice(offset, offset + limit);
      return {
        total: TENDERS.length,
        offset,
        entries: slice.map((t) => {
          const v = tenderView(t, nowSec);
          return {
            funder: v.funder, tender_id: v.tender_id, title: v.title, status: v.status, settlement: v.settlement,
            budget_wei: v.budget_wei, bond_wei: v.bond_wei, bid_count: v.bid_count, max_bids: v.max_bids,
            created_at: v.created_at, commit_by: v.commit_by, reveal_by: v.reveal_by, review_by: v.review_by, award_price: v.award_price,
          };
        }),
        has_more: offset + limit < TENDERS.length,
      };
    }
    case 'get_standing':
      return deriveStanding(String(args[0]).toLowerCase());
    default:
      throw new Error(`Sample data has no ${functionName}`);
  }
}

export const SAMPLE_TENDER_COUNT = TENDERS.length;
export const SAMPLE_LINKS = TENDERS.map((t) => ({ funder: t.funder, id: t.id, title: t.title }));
