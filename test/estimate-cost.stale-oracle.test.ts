// X21 / ADR oracle v2 (fed#745) section 5, consumer C9: estimateCost never
// returns a price from a stale or unset oracle. The bound is a time bound
// (seconds since the block that last finalised each v1 price track), never a
// block count; default 900 s (owner, 2026-11-30). estimateJobCost reads both
// the compute price and the SALT price, so both tracks must be fresh.

import { describe, expect, test, vi } from 'vitest';
import type { Address, Hex, PublicClient } from 'viem';

import { MarketplaceClient } from '../src/client.js';
import { EXPECTED_GENESIS_HASH, TESTNET_ADDRESSES } from '../src/contracts.js';
import { MarketplaceError } from '../src/types.js';

// TOK1B has no pricing oracle, compute marketplace, credit gateway or training pool, so a client
// built from the book alone refuses those calls (test/tok1b-network.test.ts). The mechanics here
// are pinned with caller-supplied addresses for the four absent contracts.
const FULL = {
  ...TESTNET_ADDRESSES,
  pricingOracle: ('0x' + 'c1'.repeat(20)) as Address,
  computeMarketplace: ('0x' + 'c2'.repeat(20)) as Address,
  bulkComputeGateway: ('0x' + 'c3'.repeat(20)) as Address,
  computePoolTraining: ('0x' + 'c4'.repeat(20)) as Address,
};
const BOOK = { addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH };

const MODEL_HASH: Hex = ('0x' + 'ab'.repeat(32)) as Hex;
const COMPUTE_BLOCK = 1_000n;
const SALT_BLOCK = 1_005n;

const nowSecs = () => BigInt(Math.floor(Date.now() / 1000));

type Oracle = {
  computeBlock?: bigint | 'revert';
  saltBlock?: bigint | 'revert';
  computeAge?: bigint;
  saltAge?: bigint;
  noTimestamps?: boolean;
};

function chain(o: Oracle) {
  const now = nowSecs();
  const timestamps = new Map<bigint, bigint>(
    o.noTimestamps
      ? []
      : [
          [COMPUTE_BLOCK, now - (o.computeAge ?? 30n)],
          [SALT_BLOCK, now - (o.saltAge ?? 30n)],
        ],
  );
  const readContract = vi.fn(async (p: { functionName: string }) => {
    const pick = (v: bigint | 'revert' | undefined, d: bigint) => {
      if (v === 'revert') throw new Error('execution reverted');
      return v ?? d;
    };
    if (p.functionName === 'lastComputeUpdateBlock') return pick(o.computeBlock, COMPUTE_BLOCK);
    if (p.functionName === 'lastSaltUpdateBlock') return pick(o.saltBlock, SALT_BLOCK);
    if (p.functionName === 'estimateJobCost') return 42n;
    throw new Error(`unexpected read ${p.functionName}`);
  });
  const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
    if (blockNumber === 0n) return { hash: EXPECTED_GENESIS_HASH, number: 0n, timestamp: 0n };
    const ts = timestamps.get(blockNumber);
    if (ts === undefined) throw new Error('block not found');
    return { hash: '0x' + '11'.repeat(32), number: blockNumber, timestamp: ts };
  });
  const priceReads = () =>
    readContract.mock.calls.filter(([p]) => p.functionName === 'estimateJobCost').length;
  return { publicClient: { readContract, getBlock } as unknown as PublicClient, priceReads };
}

const estimate = (c: MarketplaceClient) =>
  c.estimateCost({ modelHash: MODEL_HASH, inputTokens: 100n, outputTokens: 200n, tier: 0 });

async function expectRefused(o: Oracle, opts: { oracleStalenessSeconds?: number } = {}) {
  const m = chain(o);
  const c = new MarketplaceClient({ publicClient: m.publicClient, ...BOOK, ...opts });
  const err = await estimate(c).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(MarketplaceError);
  expect((err as MarketplaceError).code).toBe('price_unavailable');
  expect(m.priceReads()).toBe(0);
}

describe('estimateCost fails closed on a stale or unset oracle', () => {
  test('fresh tracks are quoted', async () => {
    const m = chain({ computeAge: 60n, saltAge: 30n });
    const c = new MarketplaceClient({ publicClient: m.publicClient, ...BOOK });
    await expect(estimate(c)).resolves.toBe(42n);
    expect(m.priceReads()).toBe(1);
  });

  test('stale compute track: no price', async () => {
    await expectRefused({ computeAge: 2_000n });
  });

  test('stale SALT track: no price (no shared clock)', async () => {
    await expectRefused({ saltAge: 2_000n });
  });

  test('unset track (never finalised by a committee round): no price', async () => {
    await expectRefused({ computeBlock: 0n });
    await expectRefused({ saltBlock: 0n });
  });

  test('unreadable freshness: no price', async () => {
    await expectRefused({ saltBlock: 'revert' });
    await expectRefused({ noTimestamps: true });
  });

  test('default bound is 900 s; a configured bound is used', async () => {
    await expectRefused({ computeAge: 1_000n });
    const m = chain({ computeAge: 1_000n });
    const c = new MarketplaceClient({ publicClient: m.publicClient, ...BOOK, oracleStalenessSeconds: 1_200 });
    await expect(estimate(c)).resolves.toBe(42n);
    await expectRefused({ computeAge: 200n }, { oracleStalenessSeconds: 120 });
  });

  test('a 0 or non-integer bound is refused at construction', () => {
    const m = chain({});
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(
        () => new MarketplaceClient({ publicClient: m.publicClient, ...BOOK, oracleStalenessSeconds: bad }),
      ).toThrow(/oracleStalenessSeconds/);
    }
  });
});
