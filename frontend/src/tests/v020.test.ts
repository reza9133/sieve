import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAMPLE_BIDDERS, SAMPLE_FUNDER_POOL, SAMPLE_FUNDER_SUSPECT, SAMPLE_LINKS, SAMPLE_TENDER_COUNT, deriveStanding, sampleRead,
} from '@/chain/sample';
import {
  bidSchema, bundleSchema, infoSchema, parseResponse, standingSchema, tenderListSchema, tenderSchema,
} from '@/chain/types';
import { phaseAt } from '@/lib/time';

const NOW = 1_800_000_000;
const read = (fn: string, ...args: unknown[]) => sampleRead(fn, args, NOW);
const bundleOf = (funder: string, id: string) => parseResponse(bundleSchema, 'get_tender_bundle', read('get_tender_bundle', funder, id));

beforeEach(() => sessionStorage.clear());

describe('v0.2.0 response schemas', () => {
  it('parses a bid from a v0.1.0 contract (no amendments field) as zero amendments', () => {
    const raw = (read('get_bid', SAMPLE_FUNDER_POOL, 'pool-roof-2026', SAMPLE_BIDDERS.switchback) as Record<string, unknown>);
    const { amendments: _omit, ...legacy } = raw;
    expect(parseResponse(bidSchema, 'get_bid', legacy).amendments).toBe(0);
    expect(parseResponse(bidSchema, 'get_bid', { ...legacy, amendments: 2 }).amendments).toBe(2);
  });
  it('accepts get_info with or without the new optional fields', () => {
    const info = read('get_info') as Record<string, unknown>;
    expect(parseResponse(infoSchema, 'get_info', info).features).toContain('amend_bid');
    const { features: _f, max_amendments_per_bid: _m, max_list_page: _p, ...legacy } = info;
    const parsed = parseResponse(infoSchema, 'get_info', legacy);
    expect(parsed.features).toBeUndefined();
    expect(parsed.version).toBe('0.4.0');
  });
  it('rejects a standing with a counter outside u32 or a non-integer wei', () => {
    const ok = read('get_standing', SAMPLE_FUNDER_POOL) as Record<string, unknown>;
    expect(() => parseResponse(standingSchema, 'get_standing', { ...ok, tenders_opened: 2 ** 32 })).toThrow(/tenders_opened/);
    expect(() => parseResponse(standingSchema, 'get_standing', { ...ok, awarded_wei: 'x' })).toThrow(/awarded_wei/);
    expect(() => parseResponse(standingSchema, 'get_standing', { ...ok, bids_won: -1 })).toThrow(/bids_won/);
  });
});

describe('sample data behaves like the contract', () => {
  it('every read passes the same schemas as a real response', () => {
    for (const link of SAMPLE_LINKS) {
      expect(() => bundleOf(link.funder, link.id)).not.toThrow();
      expect(() => parseResponse(tenderSchema, 'get_tender', read('get_tender', link.funder, link.id))).not.toThrow();
      expect(() => parseResponse(standingSchema, 'get_standing', read('get_standing', link.funder))).not.toThrow();
    }
    expect(() => parseResponse(tenderListSchema, 'list_tenders', read('list_tenders', 0, 20))).not.toThrow();
  });

  it('the bundle equals get_tender, get_bid per bidder, and get_ranking', () => {
    for (const link of SAMPLE_LINKS) {
      const bundle = bundleOf(link.funder, link.id);
      expect(bundle.tender).toEqual(parseResponse(tenderSchema, 'get_tender', read('get_tender', link.funder, link.id)));
      const bidders = (read('get_bidders', link.funder, link.id) as { bidders: string[] }).bidders;
      expect(bundle.bids.map((b) => b.bidder)).toEqual(bidders);
      for (const bid of bundle.bids) {
        expect(bid).toEqual(parseResponse(bidSchema, 'get_bid', read('get_bid', link.funder, link.id, bid.bidder)));
      }
      expect(bundle.ranking).toEqual(parseResponse(bundleSchema.shape.ranking, 'get_ranking', (read('get_ranking', link.funder, link.id) as { entries: unknown }).entries));
    }
  });

  it('ranks compliant bids by price and never lists the others', () => {
    const { bids, ranking, tender } = bundleOf(SAMPLE_FUNDER_POOL, 'pool-roof-2026');
    expect(ranking.map((r) => r.bidder)).toEqual([SAMPLE_BIDDERS.switchback, SAMPLE_BIDDERS.northwind]);
    expect(ranking[0]!.price < ranking[1]!.price).toBe(true);
    expect(tender.winner).toBe(SAMPLE_BIDDERS.switchback);
    expect(tender.award_price).toBe(ranking[0]!.price);
    expect(bids.filter((b) => b.status === 'compliant').length).toBe(ranking.length);
  });

  it('keeps sealed prices hidden and shows the amended badge data', () => {
    const { bids } = bundleOf(SAMPLE_FUNDER_POOL, 'bridge-paint-q4');
    expect(bids.every((b) => b.status === 'committed' && b.price === 0n && b.revealed_at === 0n)).toBe(true);
    expect(bids.map((b) => b.amendments)).toEqual([0, 1]);
  });

  it('conserves value in every settled tender: award + refunds + forfeits = budget + bonds', () => {
    for (const link of SAMPLE_LINKS) {
      const { tender, bids } = bundleOf(link.funder, link.id);
      if (tender.status !== 'finalized') continue;
      const kept = BigInt(bids.filter((b) => b.status !== 'withdrawn').length);
      expect(tender.award_price + tender.refunded_wei + tender.forfeited_wei).toBe(tender.budget_wei + kept * tender.bond_wei);
    }
  });

  it('covers every phase and status the UI has to render', () => {
    const phases = new Set<string>();
    const statuses = new Set<string>();
    for (const link of SAMPLE_LINKS) {
      const { tender } = bundleOf(link.funder, link.id);
      statuses.add(tender.status);
      if (tender.status === 'open') phases.add(phaseAt(BigInt(NOW), tender));
    }
    expect([...statuses].sort()).toEqual(['cancelled', 'finalized', 'open']);
    expect([...phases].sort()).toEqual(['bidding', 'reveal']);
  });

  it('answers unknown tenders and bids the way the contract does', () => {
    expect(() => read('get_tender', SAMPLE_FUNDER_POOL, 'nope')).toThrow(/Tender not found/);
    expect(() => read('get_bid', SAMPLE_FUNDER_POOL, 'pool-roof-2026', '0x' + '9'.repeat(40))).toThrow(/Bid not found/);
    expect(() => read('transfer')).toThrow(/no transfer/);
  });
});

describe('sample tender index', () => {
  it('lists newest first, pages, and caps the page size', () => {
    expect(read('get_tender_count')).toBe(SAMPLE_TENDER_COUNT);
    const all = parseResponse(tenderListSchema, 'list_tenders', read('list_tenders', 0, 1000));
    expect(all.entries.length).toBe(SAMPLE_TENDER_COUNT);
    expect(all.total).toBe(SAMPLE_TENDER_COUNT);
    const created = all.entries.map((e) => e.created_at);
    expect(created).toEqual([...created].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
    const first = parseResponse(tenderListSchema, 'list_tenders', read('list_tenders', 0, 2));
    const second = parseResponse(tenderListSchema, 'list_tenders', read('list_tenders', 2, 2));
    expect(first.has_more).toBe(true);
    expect([...first.entries, ...second.entries].map((e) => e.tender_id)).toEqual(all.entries.slice(0, 4).map((e) => e.tender_id));
    expect(parseResponse(tenderListSchema, 'list_tenders', read('list_tenders', SAMPLE_TENDER_COUNT, 5)).entries).toEqual([]);
  });
});

describe('sample standing is derived with the contract’s rules and adds up', () => {
  const standing = (owner: string) => parseResponse(standingSchema, 'get_standing', deriveStanding(owner));

  it('funder counters match the tenders', () => {
    const pool = standing(SAMPLE_FUNDER_POOL);
    expect([pool.tenders_opened, pool.tenders_awarded, pool.tenders_unawarded, pool.tenders_cancelled]).toEqual([2, 1, 0, 0]);
    expect([pool.bids_received, pool.unrevealed_received, pool.disqualified_received]).toEqual([8, 1, 1]);
    const suspect = standing(SAMPLE_FUNDER_SUSPECT);
    expect([suspect.tenders_opened, suspect.tenders_awarded, suspect.tenders_unawarded, suspect.tenders_cancelled]).toEqual([2, 0, 1, 1]);
    expect([suspect.bids_received, suspect.unrevealed_received]).toEqual([4, 3]);
  });

  it('forfeited bonds collected equal the sum of forfeited_wei of the funder’s tenders', () => {
    for (const funder of [SAMPLE_FUNDER_POOL, SAMPLE_FUNDER_SUSPECT]) {
      const sum = SAMPLE_LINKS.filter((l) => l.funder === funder).reduce((acc, l) => acc + bundleOf(l.funder, l.id).tender.forfeited_wei, 0n);
      expect(standing(funder).forfeited_collected_wei).toBe(sum);
    }
  });

  it('every bidder’s forfeited bonds equal the bonds the funders collected', () => {
    const bidders = Object.values(SAMPLE_BIDDERS);
    const lost = bidders.reduce((acc, b) => acc + standing(b).bonds_forfeited_wei, 0n);
    const collected = standing(SAMPLE_FUNDER_POOL).forfeited_collected_wei + standing(SAMPLE_FUNDER_SUSPECT).forfeited_collected_wei;
    expect(lost).toBe(collected);
  });

  it('bidder counters are internally consistent', () => {
    for (const who of Object.values(SAMPLE_BIDDERS)) {
      const s = standing(who);
      expect(s.bids_won).toBeLessThanOrEqual(s.bids_compliant);
      expect(s.bids_compliant).toBeLessThanOrEqual(s.bids_revealed);
      expect(s.bids_revealed + s.bids_withdrawn + s.bids_unrevealed).toBeLessThanOrEqual(s.bids_committed);
    }
    expect(standing(SAMPLE_BIDDERS.switchback).awarded_wei).toBe(bundleOf(SAMPLE_FUNDER_POOL, 'pool-roof-2026').tender.award_price);
  });

  it('is all zero for an address the contract has not seen', () => {
    const stranger = standing('0x' + '7'.repeat(40));
    expect(Object.entries(stranger).filter(([k]) => k !== 'owner').every(([, v]) => v === 0 || v === 0n)).toBe(true);
  });
});
