import { createClient } from 'genlayer-js';
import { TransactionStatus, type GenLayerClient, type TransactionFeeOptions, type TransactionHash } from 'genlayer-js/types';
import { CHAIN, SIEVE_ADDRESS } from './config';
import { collectStrings, extractContractMessage, parseError, type ParsedError } from './errors';
import { clearReadCache, gated } from './rpcGate';
import { isSampleMode, sampleRead } from './sample';
import {
  accountingSchema,
  bidSchema,
  biddersSchema,
  bundleSchema,
  infoSchema,
  parseResponse,
  rankingSchema,
  standingSchema,
  tenderListSchema,
  tenderSchema,
  toBigInt,
  type Accounting,
  type Bid,
  type Feature,
  type Info,
  type RankingEntry,
  type Standing,
  type Tender,
  type TenderList,
} from './types';
import { z } from 'zod';

type Hex = `0x${string}`;
const contract = SIEVE_ADDRESS as Hex;

/** Minimal EIP-1193 provider, as announced through EIP-6963. */
export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
}

let readClient: ReturnType<typeof createClient> | null = null;
function reader() {
  readClient ??= createClient({ chain: CHAIN });
  return readClient;
}

async function read(functionName: string, args: Array<string | number>, ttlMs: number): Promise<unknown> {
  if (isSampleMode()) return sampleRead(functionName, args);
  return gated(`${functionName}|${JSON.stringify(args)}`, ttlMs, () =>
    reader().readContract({ address: contract, functionName, args }),
  );
}

const TTL = { info: 5 * 60_000, view: 4_000, accounting: 8_000 };

/* ------------------------------------------------------------------------- reads */

export async function getInfo(): Promise<Info> {
  return parseResponse(infoSchema, 'get_info', await read('get_info', [], TTL.info));
}

/**
 * What this contract can do. A v0.1.0 deployment has no `features`, so every v0.2.0 call is
 * guarded by this and falls back to the v0.1.0 reads. Never throws: an unreachable RPC is "no".
 */
export async function hasFeature(feature: Feature): Promise<boolean> {
  try {
    return (await getInfo()).features?.includes(feature) ?? false;
  } catch {
    return false;
  }
}

export async function getAccounting(): Promise<Accounting> {
  return parseResponse(accountingSchema, 'get_accounting', await read('get_accounting', [], TTL.accounting));
}

export async function getAvailableCredit(owner: string): Promise<bigint> {
  return toBigInt(await read('get_available_credit', [owner.toLowerCase()], TTL.view));
}

export async function getTender(funder: string, tenderId: string): Promise<Tender> {
  return parseResponse(tenderSchema, 'get_tender', await read('get_tender', [funder.toLowerCase(), tenderId], TTL.view));
}

export async function getBid(funder: string, tenderId: string, bidder: string): Promise<Bid | null> {
  try {
    const raw = await read('get_bid', [funder.toLowerCase(), tenderId, bidder.toLowerCase()], TTL.view);
    return parseResponse(bidSchema, 'get_bid', raw);
  } catch (error) {
    if (/Bid not found/i.test(error instanceof Error ? error.message : String(error))) return null;
    throw error;
  }
}

export async function getBidders(funder: string, tenderId: string): Promise<string[]> {
  const raw = await read('get_bidders', [funder.toLowerCase(), tenderId], TTL.view);
  return parseResponse(biddersSchema, 'get_bidders', raw).bidders;
}

export async function getRanking(funder: string, tenderId: string): Promise<RankingEntry[]> {
  const raw = await read('get_ranking', [funder.toLowerCase(), tenderId], TTL.view);
  return parseResponse(rankingSchema, 'get_ranking', raw).entries;
}

export interface TenderBundle {
  tender: Tender;
  bids: Bid[];
  ranking: RankingEntry[];
  fetchedAt: number;
}

/** v0.2.0: a page of the on-chain tender index, newest first. */
export async function listTenders(offset: number, limit: number): Promise<TenderList> {
  return parseResponse(tenderListSchema, 'list_tenders', await read('list_tenders', [offset, limit], TTL.view));
}

/** v0.2.0: behaviour counters for an address, as funder and as bidder. */
export async function getStanding(owner: string): Promise<Standing> {
  return parseResponse(standingSchema, 'get_standing', await read('get_standing', [owner.toLowerCase()], TTL.view));
}

/**
 * One tender page worth of data. On a v0.2.0 contract that is a single `get_tender_bundle` read.
 * On v0.1.0 it is get_tender, get_bidders, get_ranking and one get_bid per bidder (max 16).
 */
export async function loadTenderBundle(funder: string, tenderId: string): Promise<TenderBundle> {
  if (await hasFeature('tender_bundle')) {
    const raw = await read('get_tender_bundle', [funder.toLowerCase(), tenderId], TTL.view);
    const parsed = parseResponse(bundleSchema, 'get_tender_bundle', raw);
    const bids = [...parsed.bids].sort((a, b) => a.index - b.index);
    return { tender: parsed.tender, bids, ranking: parsed.ranking, fetchedAt: Date.now() };
  }
  return loadTenderBundleLegacy(funder, tenderId);
}

async function loadTenderBundleLegacy(funder: string, tenderId: string): Promise<TenderBundle> {
  const tender = await getTender(funder, tenderId);
  const [bidders, ranking] = await Promise.all([getBidders(funder, tenderId), getRanking(funder, tenderId)]);
  // rpcGate limits concurrency; this just fans out the (bounded) per-bidder reads.
  const bids = (await Promise.all(bidders.slice(0, 16).map((b) => getBid(funder, tenderId, b)))).filter(
    (b): b is Bid => b !== null,
  );
  bids.sort((a, b) => a.index - b.index);
  return { tender, bids, ranking, fetchedAt: Date.now() };
}

/* ------------------------------------------------------------------------ writes */

export interface OpenTenderArgs {
  tenderId: string;
  title: string;
  summary: string;
  requirementsUrl: string;
  requirementsHash: string;
  requirementCount: number;
  budgetWei: bigint;
  bondWei: bigint;
  maxBids: number;
  commitBy: bigint;
  revealBy: bigint;
}

export interface TxProgress {
  stage: 'awaiting-wallet' | 'submitted' | 'finalizing' | 'done' | 'failed';
  hash?: string;
}

export interface TxOutcome {
  hash: string;
  ok: boolean;
  error?: ParsedError;
  /** True when the wait timed out; the transaction may still finalize. */
  timedOut?: boolean;
}

const lower = (v: string) => v.toLowerCase();

/**
 * Studio v0.123 (Consensus v0.6) rejects a write that carries no `fees`. Every lifecycle write
 * pays for one consensus round with this execution budget (0.1 GEN is a cap, not a charge: the
 * unused part is refunded).
 */
export const EXECUTION_BUDGET_PER_ROUND = 100_000_000_000_000_000n;

/** Which fee estimate a write needs. `withdraw` simulates the call so its native transfer is priced. */
type FeeKind = 'standard' | 'withdraw';

type FeeEstimator = Pick<GenLayerClient<typeof CHAIN>, 'estimateTransactionFees' | 'estimateTransactionFeesForWrite'>;

/** The `fees` option of writeContract, built from an estimate. No legacy `gas` override is sent. */
export async function estimateWriteFees(client: FeeEstimator, kind: FeeKind, account: Hex): Promise<TransactionFeeOptions> {
  const standard = async () => {
    const est = await client.estimateTransactionFees({ executionBudgetPerRound: EXECUTION_BUDGET_PER_ROUND });
    return { distribution: est.distribution, feeValue: est.feeValue };
  };
  if (kind === 'standard') return standard();
  try {
    // withdraw_credit emits a native transfer; simulating it puts `messageAllocations` into the fees.
    const est = await client.estimateTransactionFeesForWrite({
      account: { address: account, type: 'json-rpc' },
      address: contract,
      functionName: 'withdraw_credit',
      args: [],
      value: 0n,
    });
    return {
      distribution: est.distribution,
      feeValue: est.feeValue,
      ...(est.messageAllocations ? { messageAllocations: est.messageAllocations } : {}),
    };
  } catch {
    return standard();
  }
}

/**
 * A client whose account is the connected address and whose transactions are sent through the
 * wallet the user picked. genlayer-js routes eth_sendTransaction/eth_accounts through `provider`
 * and only falls back to window.ethereum when none is given; we always give one.
 */
export function createWriter(provider: Eip1193Provider, account: string) {
  const client = createClient({ chain: CHAIN, account: account as Hex, provider });

  async function send(
    functionName: string,
    args: Array<string | bigint | number>,
    value: bigint | undefined,
    onProgress?: (p: TxProgress) => void,
    feeKind: FeeKind = 'standard',
  ): Promise<TxOutcome> {
    onProgress?.({ stage: 'awaiting-wallet' });
    let hash: string;
    try {
      const fees = await estimateWriteFees(client, feeKind, account as Hex);
      hash = (await client.writeContract({
        address: contract,
        functionName,
        args,
        value: value ?? 0n,
        fees,
      })) as string;
    } catch (error) {
      onProgress?.({ stage: 'failed' });
      return { hash: '', ok: false, error: parseError(error) };
    }
    onProgress?.({ stage: 'submitted', hash });
    onProgress?.({ stage: 'finalizing', hash });
    clearReadCache();
    try {
      const receipt = await reader().waitForTransactionReceipt({
        hash: hash as TransactionHash,
        status: TransactionStatus.FINALIZED,
        interval: 4000,
        retries: 90,
      });
      const outcome = interpretReceipt(hash, receipt);
      onProgress?.({ stage: outcome.ok ? 'done' : 'failed', hash });
      clearReadCache();
      return outcome;
    } catch (error) {
      const parsed = parseError(error);
      onProgress?.({ stage: 'failed', hash });
      const timedOut = /retries|timed? ?out|not found/i.test(parsed.details);
      return {
        hash,
        ok: false,
        timedOut,
        error: timedOut
          ? {
              ...parsed,
              message: 'The transaction was submitted but has not finalized yet. Check the explorer, then refresh.',
            }
          : parsed,
      };
    }
  }

  return {
    address: lower(account),
    depositCredit: (valueWei: bigint, p?: (s: TxProgress) => void) => send('deposit_credit', [], valueWei, p),
    withdrawCredit: (p?: (s: TxProgress) => void) => send('withdraw_credit', [], undefined, p, 'withdraw'),
    openTender: (a: OpenTenderArgs, p?: (s: TxProgress) => void) =>
      send(
        'open_tender',
        [
          a.tenderId.trim(),
          a.title,
          a.summary,
          a.requirementsUrl.trim(),
          a.requirementsHash.trim().toLowerCase(),
          BigInt(a.requirementCount),
          a.budgetWei,
          a.bondWei,
          BigInt(a.maxBids),
          a.commitBy,
          a.revealBy,
        ],
        undefined,
        p,
      ),
    cancelTender: (tenderId: string, p?: (s: TxProgress) => void) => send('cancel_tender', [tenderId], undefined, p),
    commitBid: (funder: string, tenderId: string, commitment: string, p?: (s: TxProgress) => void) =>
      send('commit_bid', [lower(funder), tenderId, commitment], undefined, p),
    amendBid: (funder: string, tenderId: string, commitment: string, p?: (s: TxProgress) => void) =>
      send('amend_bid', [lower(funder), tenderId, commitment], undefined, p),
    withdrawBid: (funder: string, tenderId: string, p?: (s: TxProgress) => void) =>
      send('withdraw_bid', [lower(funder), tenderId], undefined, p),
    revealBid: (
      funder: string,
      tenderId: string,
      priceWei: bigint,
      proposalUrl: string,
      proposalHash: string,
      salt: string,
      p?: (s: TxProgress) => void,
    ) => send('reveal_bid', [lower(funder), tenderId, priceWei, proposalUrl, proposalHash, salt], undefined, p),
    reviewBid: (funder: string, tenderId: string, bidder: string, p?: (s: TxProgress) => void) =>
      send('review_bid', [lower(funder), tenderId, lower(bidder)], undefined, p),
    finalizeTender: (funder: string, tenderId: string, p?: (s: TxProgress) => void) =>
      send('finalize_tender', [lower(funder), tenderId], undefined, p),
  };
}

export type Writer = ReturnType<typeof createWriter>;

/* ------------------------------------------------------------------ receipt reading */

const receiptShape = z
  .object({
    txExecutionResultName: z.string().optional(),
    statusName: z.string().optional(),
    status: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

/**
 * GenLayer can finalize a transaction whose contract execution failed, so the execution result,
 * not the consensus status, decides success. The `[EXPECTED] ...` message is searched for in the
 * whole receipt because its exact location (leader receipt error/result) is not guaranteed.
 */
export function interpretReceipt(hash: string, receipt: unknown): TxOutcome {
  const parsed = receiptShape.safeParse(receipt);
  const execution = parsed.success ? parsed.data.txExecutionResultName : undefined;
  const status = parsed.success ? (parsed.data.statusName ?? String(parsed.data.status ?? '')) : '';
  if (execution === 'FINISHED_WITH_RETURN') return { hash, ok: true };
  if (execution === 'FINISHED_WITH_ERROR') {
    const message = extractContractMessage(receipt);
    return {
      hash,
      ok: false,
      error: {
        kind: 'contract',
        message: message ?? 'The contract rejected this call. Open the details for the raw result.',
        details: collectStrings(receipt).filter((s) => s.length < 600).slice(0, 12).join('\n'),
      },
    };
  }
  if (status === 'CANCELED' || status === 'UNDETERMINED') {
    return {
      hash,
      ok: false,
      error: { kind: 'network', message: `The network ended this transaction as ${status.toLowerCase()}.`, details: status },
    };
  }
  return {
    hash,
    ok: false,
    error: {
      kind: 'unknown',
      message: 'The execution result is not available yet. Check the explorer, then refresh.',
      details: `execution=${String(execution)} status=${status}`,
    },
  };
}
