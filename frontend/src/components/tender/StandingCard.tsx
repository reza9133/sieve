import type { ReactNode } from 'react';
import { getStanding, hasFeature } from '@/chain/sieveClient';
import type { Standing } from '@/chain/types';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Gen } from '@/components/ui/Gen';
import { ErrorState, Notice } from '@/components/ui/Notice';
import { Skeleton } from '@/components/ui/Skeleton';
import { useLoad } from '@/hooks/useLoad';
import { funderSignal, hasAnyHistory, percent, revealReliability, winRate, type SignalLevel } from '@/lib/standing';

const TONE: Record<SignalLevel, Tone> = { none: 'neutral', low: 'success', watch: 'warning', high: 'danger' };
const METER: Record<SignalLevel, string> = { none: 'bg-muted', low: 'bg-success', watch: 'bg-warning', high: 'bg-danger' };

function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div title={hint}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 font-display text-lg font-semibold">{children}</dd>
    </div>
  );
}

export function FunderRecord({ s }: { s: Standing }) {
  const signal = funderSignal(s);
  return (
    <div className="space-y-4" data-testid="funder-record">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={TONE[signal.level]}>{signal.headline}</Badge>
        {signal.share !== null && (
          <div
            role="meter"
            aria-label="Share of sealed bids never revealed"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(signal.share * 100)}
            className="h-2 w-40 overflow-hidden rounded-full bg-surface-2"
          >
            <div className={`h-full rounded-full ${METER[signal.level]}`} style={{ width: `${Math.max(4, Math.round(signal.share * 100))}%` }} />
          </div>
        )}
      </div>
      <p className="max-w-[68ch] text-sm leading-6 text-muted">{signal.detail}</p>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Stat label="Tenders opened">{s.tenders_opened}</Stat>
        <Stat label="Awarded">{s.tenders_awarded}</Stat>
        <Stat label="No compliant bid">{s.tenders_unawarded}</Stat>
        <Stat label="Cancelled">{s.tenders_cancelled}</Stat>
        <Stat label="Sealed bids received">{s.bids_received}</Stat>
        <Stat label="Never revealed" hint="Sealed bids on this funder’s tenders that were not revealed in time">
          {s.unrevealed_received}
        </Stat>
        <Stat label="Disqualified">{s.disqualified_received}</Stat>
        <Stat label="Bonds collected" hint="Forfeited bonds credited to this funder">
          <Gen wei={s.forfeited_collected_wei} />
        </Stat>
      </dl>
    </div>
  );
}

export function BidderRecord({ s }: { s: Standing }) {
  const reliable = revealReliability(s);
  const wins = winRate(s);
  return (
    <div className="space-y-4" data-testid="bidder-record">
      <p className="text-sm text-muted">
        {reliable === null ? 'Too few bids to judge reliability.' : `Revealed ${percent(reliable)} of the bids they kept.`}
        {wins !== null && ` Won ${percent(wins)} of the bids they revealed.`}
      </p>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Stat label="Sealed bids">{s.bids_committed}</Stat>
        <Stat label="Revealed">{s.bids_revealed}</Stat>
        <Stat label="Compliant">{s.bids_compliant}</Stat>
        <Stat label="Won">{s.bids_won}</Stat>
        <Stat label="Noncompliant">{s.bids_noncompliant}</Stat>
        <Stat label="Disqualified">{s.bids_disqualified}</Stat>
        <Stat label="Never revealed">{s.bids_unrevealed}</Stat>
        <Stat label="Awarded in total">
          <Gen wei={s.awarded_wei} />
        </Stat>
      </dl>
    </div>
  );
}

interface Props {
  owner: string;
  role: 'funder' | 'bidder' | 'both';
  title?: string;
}

/** Loads one address’s on-chain standing and shows the side(s) that matter for this page. */
export function StandingCard({ owner, role, title }: Props) {
  const state = useLoad(
    async () => ((await hasFeature('standing')) ? getStanding(owner) : null),
    [owner],
    { enabled: Boolean(owner) },
  );
  const heading = title ?? (role === 'funder' ? 'Funder track record' : role === 'bidder' ? 'Bidder track record' : 'Track record');
  return (
    <section className="surface space-y-4 p-5" aria-label={heading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{heading}</h3>
        <span className="text-xs text-muted">Counted by the contract, not reported by anyone</span>
      </div>
      {state.loading ? (
        <div className="space-y-3" role="status" aria-label="Loading track record">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : state.error ? (
        <ErrorState error={state.error} onRetry={state.reload} title="Could not read the track record" />
      ) : state.data === null ? (
        <Notice kind="info" title="Not tracked on this contract">
          This deployment predates v0.2.0, which counts every address’s tenders, bids and forfeitures on chain.
        </Notice>
      ) : !hasAnyHistory(state.data) ? (
        <p className="text-sm text-muted">No history on this contract yet.</p>
      ) : (
        <div className="space-y-6">
          {(role === 'funder' || role === 'both') && state.data.tenders_opened > 0 && <FunderRecord s={state.data} />}
          {(role === 'bidder' || role === 'both') && state.data.bids_committed > 0 && <BidderRecord s={state.data} />}
          {role === 'funder' && state.data.tenders_opened === 0 && <p className="text-sm text-muted">This address has not opened a tender.</p>}
          {role === 'bidder' && state.data.bids_committed === 0 && <p className="text-sm text-muted">This address has not bid on a tender.</p>}
        </div>
      )}
    </section>
  );
}
