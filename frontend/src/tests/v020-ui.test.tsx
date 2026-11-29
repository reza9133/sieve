import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearReadCache } from '@/chain/rpcGate';
import { SAMPLE_FUNDER_POOL, SAMPLE_FUNDER_SUSPECT } from '@/chain/sample';
import { SampleBanner } from '@/components/layout/SampleBanner';
import { StandingCard } from '@/components/tender/StandingCard';
import { TenderIndex, matchesFilter } from '@/components/tender/TenderIndex';
import Demo from '@/pages/Demo';
import type { TenderListEntry } from '@/chain/types';

const wrap = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

beforeEach(() => {
  clearReadCache();
  sessionStorage.setItem('sieve:sample-mode', '1');
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('StandingCard', () => {
  it('shows the crowd-out signal, a meter and the counters for a worrying funder', async () => {
    wrap(<StandingCard owner={SAMPLE_FUNDER_SUSPECT} role="funder" />);
    expect(await screen.findByText('75% of sealed bids were never revealed')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: /never revealed/i })).toHaveAttribute('aria-valuenow', '75');
    const record = screen.getByTestId('funder-record');
    expect(within(record).getByText('Sealed bids received').nextSibling).toHaveTextContent('4');
    expect(within(record).getByText('Never revealed').nextSibling).toHaveTextContent('3');
    expect(screen.getByText(/innocent causes/)).toBeInTheDocument();
  });
  it('calls a healthy record healthy and shows no bidder section for a funder-only card', async () => {
    wrap(<StandingCard owner={SAMPLE_FUNDER_POOL} role="funder" />);
    expect(await screen.findByText('13% of sealed bids were never revealed')).toBeInTheDocument();
    expect(screen.getByText(/Within the range/)).toBeInTheDocument();
    expect(screen.queryByTestId('bidder-record')).not.toBeInTheDocument();
  });
  it('says so plainly for an address with no history', async () => {
    wrap(<StandingCard owner={'0x' + '9'.repeat(40)} role="both" />);
    expect(await screen.findByText('No history on this contract yet.')).toBeInTheDocument();
  });
});

describe('TenderIndex', () => {
  it('lists the sample tenders, filters by status and by text, and has nothing more to load', async () => {
    wrap(<TenderIndex />);
    expect(await screen.findByText('Community pool roof renovation')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('5 on this contract')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Load older/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Finalized' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelled' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.change(screen.getByLabelText(/Filter loaded tenders/), { target: { value: 'LIGHTING' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(/Filter loaded tenders/), { target: { value: 'zzz' } });
    expect(screen.getByText('No loaded tender matches')).toBeInTheDocument();
  });
  it('links every row to its tender page', async () => {
    wrap(<TenderIndex />);
    const link = await screen.findByRole('link', { name: 'Community pool roof renovation' });
    expect(link).toHaveAttribute('href', `/tender/${SAMPLE_FUNDER_POOL}/pool-roof-2026`);
  });
  it('explains itself on a contract without an index', async () => {
    sessionStorage.clear();
    const { createClient } = await import('genlayer-js');
    void createClient; // the real client is never reached: get_info is stubbed below
    vi.doMock('@/chain/sieveClient', () => ({ hasFeature: async () => false, listTenders: async () => { throw new Error('unreachable'); } }));
    vi.resetModules();
    const { TenderIndex: Legacy } = await import('@/components/tender/TenderIndex');
    render(<MemoryRouter><Legacy /></MemoryRouter>);
    expect(await screen.findByText('This contract has no tender index')).toBeInTheDocument();
    vi.doUnmock('@/chain/sieveClient');
  });
});

describe('matchesFilter', () => {
  const entry = { title: 'Pool Roof', tender_id: 'pool-1', funder: '0xabc', status: 'open' } as unknown as TenderListEntry;
  it('combines status and a case-insensitive query over title, id and funder', () => {
    expect(matchesFilter(entry, 'all', '')).toBe(true);
    expect(matchesFilter(entry, 'open', 'ROOF')).toBe(true);
    expect(matchesFilter(entry, 'open', 'pool-1')).toBe(true);
    expect(matchesFilter(entry, 'open', '0xABC')).toBe(true);
    expect(matchesFilter(entry, 'finalized', '')).toBe(false);
    expect(matchesFilter(entry, 'all', 'nope')).toBe(false);
  });
});

describe('SampleBanner', () => {
  it('is visible in sample mode and absent otherwise', () => {
    const { unmount } = wrap(<SampleBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Sample data');
    unmount();
    sessionStorage.clear();
    wrap(<SampleBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('Demo page', () => {
  const chapters = {
    duration: 60,
    chapters: [
      { id: 'a', start: 0, title: 'First', caption: 'First caption' },
      { id: 'b', start: 20, title: 'Second', caption: 'Second caption' },
      { id: 'c', start: 40, title: 'Third', caption: 'Third caption' },
    ],
  };
  it('lists chapters from chapters.json and seeks the video when one is chosen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => chapters })));
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const { container } = wrap(<Demo />);
    const button = await screen.findByRole('button', { name: /Second/ });
    fireEvent.click(button);
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect((container.querySelector('video') as HTMLVideoElement).currentTime).toBe(20);
    expect(screen.getByText(/1:00 long/)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
  it('degrades to the sample-data entry points when the video or chapters are missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    const { container } = wrap(<Demo />);
    fireEvent.error(container.querySelector('video') as HTMLVideoElement);
    expect(await screen.findByText('The demo video is not part of this build')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open with sample data' })).toHaveLength(4);
    vi.unstubAllGlobals();
  });
});
