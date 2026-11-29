import { beforeEach, describe, expect, it, vi } from 'vitest';

const readContract = vi.fn();
const writeContract = vi.fn();
const waitForTransactionReceipt = vi.fn();
const estimateTransactionFees = vi.fn();
const estimateTransactionFeesForWrite = vi.fn();
vi.mock('genlayer-js', () => ({
  createClient: () => ({
    readContract,
    writeContract,
    waitForTransactionReceipt,
    estimateTransactionFees,
    estimateTransactionFeesForWrite,
  }),
}));

import { clearReadCache } from '@/chain/rpcGate';
import {
  EXECUTION_BUDGET_PER_ROUND,
  createWriter,
  getStanding,
  hasFeature,
  listTenders,
  loadTenderBundle,
} from '@/chain/sieveClient';
import { sampleRead } from '@/chain/sample';

const FUNDER = '0x5a1e5000000000000000000000000000000000a1';
const NOW = 1_800_000_000;
const sample = (fn: string, args: unknown[]) => sampleRead(fn, args, NOW);
const DISTRIBUTION = { executionBudgetPerRound: EXECUTION_BUDGET_PER_ROUND, marker: 'standard' };
const ESTIMATE = { distribution: DISTRIBUTION, feeValue: 123n, policy: { enabled: true }, observed: {} };
const WITHDRAW_ALLOCATIONS = [{ recipient: '0x' + '2'.repeat(40), value: 5n }];
const calls = () => readContract.mock.calls.map((c) => (c[0] as { functionName: string }).functionName);

const legacyInfo = () => {
  const { features: _f, max_amendments_per_bid: _a, max_list_page: _p, ...rest } = sample('get_info', []) as Record<string, unknown>;
  return { ...rest, version: '0.1.0' };
};

/** A fake contract: answers each read from sample data, with get_info chosen per test. */
function serve(info: () => unknown, only?: (fn: string) => boolean) {
  readContract.mockImplementation(async ({ functionName, args }: { functionName: string; args: unknown[] }) => {
    if (only && !only(functionName)) throw new Error(`[EXPECTED] Method ${functionName} not found`);
    return functionName === 'get_info' ? info() : sample(functionName, args);
  });
}

beforeEach(() => {
  clearReadCache();
  sessionStorage.clear();
  readContract.mockReset();
  writeContract.mockReset();
  waitForTransactionReceipt.mockReset();
  estimateTransactionFees.mockReset();
  estimateTransactionFeesForWrite.mockReset();
  estimateTransactionFees.mockResolvedValue(ESTIMATE);
  estimateTransactionFeesForWrite.mockResolvedValue({
    ...ESTIMATE,
    distribution: { ...DISTRIBUTION, marker: 'withdraw' },
    messageAllocations: WITHDRAW_ALLOCATIONS,
  });
});

describe('feature detection', () => {
  it('is true only for features the contract advertises', async () => {
    serve(() => sample('get_info', []));
    expect(await hasFeature('tender_bundle')).toBe(true);
    expect(await hasFeature('standing')).toBe(true);
  });
  it('is false for a v0.1.0 contract', async () => {
    serve(legacyInfo);
    expect(await hasFeature('tender_bundle')).toBe(false);
    expect(await hasFeature('amend_bid')).toBe(false);
  });
  it('is false, not an exception, when the RPC fails', async () => {
    readContract.mockRejectedValue(new Error('[EXPECTED] boom'));
    await expect(hasFeature('standing')).resolves.toBe(false);
  });
});

describe('loadTenderBundle', () => {
  it('uses one get_tender_bundle read on a v0.2.0 contract', async () => {
    serve(() => sample('get_info', []));
    const bundle = await loadTenderBundle(FUNDER, 'pool-roof-2026');
    expect(calls().filter((c) => c !== 'get_info')).toEqual(['get_tender_bundle']);
    expect(bundle.tender.tender_id).toBe('pool-roof-2026');
    expect(bundle.bids).toHaveLength(6);
    expect(bundle.bids.map((b) => b.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(bundle.ranking).toHaveLength(2);
  });
  it('falls back to the v0.1.0 reads and returns the same data', async () => {
    serve(legacyInfo);
    const legacy = await loadTenderBundle(FUNDER, 'pool-roof-2026');
    const used = calls().filter((c) => c !== 'get_info');
    expect(used).not.toContain('get_tender_bundle');
    expect(used.filter((c) => c === 'get_bid')).toHaveLength(6);
    expect(used).toEqual(expect.arrayContaining(['get_tender', 'get_bidders', 'get_ranking']));
    clearReadCache();
    readContract.mockReset();
    serve(() => sample('get_info', []));
    const modern = await loadTenderBundle(FUNDER, 'pool-roof-2026');
    expect(legacy.tender).toEqual(modern.tender);
    expect(legacy.bids).toEqual(modern.bids);
    expect(legacy.ranking).toEqual(modern.ranking);
  });
  it('reports a missing tender as not found on both paths', async () => {
    serve(() => sample('get_info', []));
    await expect(loadTenderBundle(FUNDER, 'nope')).rejects.toThrow(/not found/i);
    clearReadCache();
    serve(legacyInfo);
    await expect(loadTenderBundle(FUNDER, 'nope')).rejects.toThrow(/not found/i);
  });
  it('rejects a malformed bundle instead of rendering it', async () => {
    readContract.mockImplementation(async ({ functionName }: { functionName: string }) =>
      functionName === 'get_info' ? sample('get_info', []) : { tender: {}, bids: [], ranking: [] });
    await expect(loadTenderBundle(FUNDER, 'x')).rejects.toThrow(/get_tender_bundle/);
  });
});

describe('index and standing reads', () => {
  it('lists tenders and parses the page', async () => {
    serve(() => sample('get_info', []));
    const page = await listTenders(0, 3);
    expect(page.entries).toHaveLength(3);
    expect(page.total).toBe(5);
    expect(page.has_more).toBe(true);
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: 'list_tenders', args: [0, 3] }));
  });
  it('lowercases the address it asks about and parses counters', async () => {
    serve(() => sample('get_info', []));
    const s = await getStanding(FUNDER.toUpperCase().replace('0X', '0x'));
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: 'get_standing', args: [FUNDER] }));
    expect(s.tenders_opened).toBe(2);
  });
});

describe('amendBid', () => {
  it('sends amend_bid with the funder lowercased and no value, and reports success', async () => {
    writeContract.mockResolvedValue('0xabc');
    waitForTransactionReceipt.mockResolvedValue({ txExecutionResultName: 'FINISHED_WITH_RETURN', statusName: 'FINALIZED' });
    const writer = createWriter({ request: vi.fn() }, '0x' + '2'.repeat(40));
    const result = await writer.amendBid(FUNDER.replace('a1', 'A1'), 'pool-roof-2026', '0x' + 'cd'.repeat(32));
    expect(result.ok).toBe(true);
    expect(writeContract).toHaveBeenCalledWith({
      address: expect.any(String), functionName: 'amend_bid', args: [FUNDER, 'pool-roof-2026', '0x' + 'cd'.repeat(32)], value: 0n,
      fees: { distribution: DISTRIBUTION, feeValue: 123n },
    });
  });
  it('surfaces the contract’s own rejection message', async () => {
    writeContract.mockResolvedValue('0xabc');
    waitForTransactionReceipt.mockResolvedValue({
      txExecutionResultName: 'FINISHED_WITH_ERROR', statusName: 'FINALIZED', result: { message: '[EXPECTED] Amendment limit reached' },
    });
    const writer = createWriter({ request: vi.fn() }, '0x' + '2'.repeat(40));
    const result = await writer.amendBid(FUNDER, 'pool-roof-2026', '0x' + 'cd'.repeat(32));
    expect(result.ok).toBe(false);
    expect(result.error?.message).toMatch(/Amendment limit reached/);
  });
  it('does not touch the network in sample mode', async () => {
    sessionStorage.setItem('sieve:sample-mode', '1');
    expect((await listTenders(0, 20)).entries).toHaveLength(5);
    expect(readContract).not.toHaveBeenCalled();
  });
});

describe('Consensus v0.6 fees', () => {
  const ACCOUNT = '0x' + '2'.repeat(40);
  const ok = () => {
    writeContract.mockResolvedValue('0xabc');
    waitForTransactionReceipt.mockResolvedValue({ txExecutionResultName: 'FINISHED_WITH_RETURN', statusName: 'FINALIZED' });
  };
  const sent = () => (writeContract.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;

  it('estimates fees with the 0.1 GEN round budget for every standard write and sends no gas override', async () => {
    const writer = createWriter({ request: vi.fn() }, ACCOUNT);
    const writes: Array<[string, () => Promise<{ ok: boolean }>]> = [
      ['deposit_credit', () => writer.depositCredit(10n ** 15n)],
      ['cancel_tender', () => writer.cancelTender('pool-roof-2026')],
      ['commit_bid', () => writer.commitBid(FUNDER, 'pool-roof-2026', '0x' + 'ab'.repeat(32))],
      ['amend_bid', () => writer.amendBid(FUNDER, 'pool-roof-2026', '0x' + 'cd'.repeat(32))],
    ];
    for (const [fn, run] of writes) {
      writeContract.mockReset();
      estimateTransactionFees.mockClear();
      ok();
      expect((await run()).ok).toBe(true);
      expect(estimateTransactionFees).toHaveBeenCalledWith({ executionBudgetPerRound: 100000000000000000n });
      expect(estimateTransactionFeesForWrite).not.toHaveBeenCalled();
      expect(sent().functionName).toBe(fn);
      expect(sent().fees).toEqual({ distribution: DISTRIBUTION, feeValue: 123n });
      expect(sent()).not.toHaveProperty('gas');
    }
  });

  it('prices withdraw_credit by simulating the write so messageAllocations reach the fees', async () => {
    ok();
    const writer = createWriter({ request: vi.fn() }, ACCOUNT);
    expect((await writer.withdrawCredit()).ok).toBe(true);
    expect(estimateTransactionFeesForWrite).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: 'withdraw_credit', args: [], value: 0n, address: expect.any(String) }),
    );
    expect(sent().fees).toEqual({
      distribution: { ...DISTRIBUTION, marker: 'withdraw' },
      feeValue: 123n,
      messageAllocations: WITHDRAW_ALLOCATIONS,
    });
    expect(sent()).not.toHaveProperty('gas');
  });

  it('falls back to the generic estimate when the withdraw simulation fails', async () => {
    estimateTransactionFeesForWrite.mockRejectedValue(new Error('simulation reverted'));
    ok();
    const writer = createWriter({ request: vi.fn() }, ACCOUNT);
    expect((await writer.withdrawCredit()).ok).toBe(true);
    expect(estimateTransactionFees).toHaveBeenCalledWith({ executionBudgetPerRound: 100000000000000000n });
    expect(sent().fees).toEqual({ distribution: DISTRIBUTION, feeValue: 123n });
  });

  it('reports a failed fee estimate as a failed write without sending a transaction', async () => {
    estimateTransactionFees.mockRejectedValue(new Error('[EXPECTED] fee policy unavailable'));
    const writer = createWriter({ request: vi.fn() }, ACCOUNT);
    const result = await writer.depositCredit(10n ** 15n);
    expect(result.ok).toBe(false);
    expect(writeContract).not.toHaveBeenCalled();
  });
});
