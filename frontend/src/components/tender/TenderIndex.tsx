import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { hasFeature, listTenders } from '@/chain/sieveClient';
import type { TENDER_STATUSES} from '@/chain/types';
import { type TenderListEntry } from '@/chain/types';
import { parseError, type ParsedError } from '@/chain/errors';
import { shortAddress } from '@/components/ui/Addr';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Gen } from '@/components/ui/Gen';
import { EmptyState, ErrorState, Notice } from '@/components/ui/Notice';
import { Skeleton } from '@/components/ui/Skeleton';
import { useNow } from '@/hooks/useNow';
import { formatDuration, nextBoundary, phaseAt, PHASE_LABEL } from '@/lib/time';
import { TenderStatusBadge } from './Badges';

const PAGE = 10;
type Filter = 'all' | (typeof TENDER_STATUSES)[number];
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'finalized', label: 'Finalized' },
  { id: 'cancelled', label: 'Cancelled' },
];

export function matchesFilter(entry: TenderListEntry, filter: Filter, query: string): boolean {
  if (filter !== 'all' && entry.status !== filter) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [entry.title, entry.tender_id, entry.funder].some((v) => v.toLowerCase().includes(q));
}

function Row({ entry, now }: { entry: TenderListEntry; now: bigint }) {
  const phase = entry.status === 'open' ? phaseAt(now, entry) : null;
  const next = entry.status === 'open' ? nextBoundary(now, entry) : null;
  return (
    <li className="surface flex flex-col gap-3 p-4 transition-shadow hover:shadow-lift sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <Link
          to={`/tender/${entry.funder}/${encodeURIComponent(entry.tender_id)}`}
          className="block truncate font-display text-lg font-semibold text-text hover:text-accent"
        >
          {entry.title}
        </Link>
        <p className="mono truncate text-xs text-muted">
          {entry.tender_id} by {shortAddress(entry.funder)}
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <TenderStatusBadge status={entry.status} />
          {phase && <Badge tone="accent">{PHASE_LABEL[phase]} phase</Badge>}
          {next && (
            <span className="text-xs text-muted">
              {next.label} in {formatDuration(next.at - now)}
            </span>
          )}
        </div>
      </div>
      <dl className="grid flex-none grid-cols-3 gap-x-6 text-sm sm:text-right">
        <div>
          <dt className="text-xs text-muted">Budget</dt>
          <dd className="font-semibold">
            <Gen wei={entry.budget_wei} decimals={3} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Bids</dt>
          <dd className="font-semibold">
            {entry.bid_count} / {entry.max_bids}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{entry.status === 'finalized' && entry.award_price > 0n ? 'Awarded at' : 'Bond'}</dt>
          <dd className="font-semibold">
            <Gen wei={entry.status === 'finalized' && entry.award_price > 0n ? entry.award_price : entry.bond_wei} decimals={3} />
          </dd>
        </div>
      </dl>
    </li>
  );
}

/**
 * The on-chain tender index (v0.2.0). Pages are fetched on demand, newest first, so the site stays
 * well inside the RPC rate limit. A v0.1.0 contract has no index and this explains why.
 */
export function TenderIndex() {
  const now = useNow(15000);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<TenderListEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ParsedError | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  const loadPage = useCallback(async (offset: number) => {
    setLoading(true);
    setError(null);
    try {
      const page = await listTenders(offset, PAGE);
      setEntries((prev) => (offset === 0 ? page.entries : [...prev, ...page.entries]));
      setTotal(page.total);
      setHasMore(page.has_more);
    } catch (e) {
      setError(parseError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void hasFeature('tender_index').then((ok) => {
      if (cancelled) return;
      setSupported(ok);
      if (ok) void loadPage(0);
      else setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [loadPage]);

  const visible = useMemo(() => entries.filter((e) => matchesFilter(e, filter, query)), [entries, filter, query]);

  if (supported === false) {
    return (
      <Notice kind="info" title="This contract has no tender index">
        The deployment this site points at predates v0.2.0, so tenders can only be found by funder address and tender id. Newer deployments list every tender here, newest first.
      </Notice>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-full border px-3 py-1 text-sm transition-colors ${filter === f.id ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:text-text'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          className="input max-w-xs flex-1"
          type="search"
          placeholder="Filter loaded tenders"
          aria-label="Filter loaded tenders by title, id or funder"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {supported && <span className="text-sm text-muted">{total} on this contract</span>}
      </div>

      {error && <ErrorState error={error} onRetry={() => void loadPage(entries.length)} title="Could not load the tender index" />}
      {loading && entries.length === 0 ? (
        <div className="space-y-3" role="status" aria-label="Loading tenders">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : visible.length === 0 && !error ? (
        <EmptyState title={entries.length === 0 ? 'No tenders on this contract yet' : 'No loaded tender matches'}>
          {entries.length === 0 ? 'Open the first one from “Open a tender”.' : hasMore ? 'Load more to search further back.' : 'Try another filter.'}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {visible.map((entry) => (
            <Row key={`${entry.funder}:${entry.tender_id}`} entry={entry} now={now} />
          ))}
        </ul>
      )}
      {hasMore && (
        <Button variant="secondary" onClick={() => void loadPage(entries.length)} disabled={loading}>
          {loading ? 'Loading…' : 'Load older tenders'}
        </Button>
      )}
    </div>
  );
}
