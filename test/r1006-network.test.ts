// Address book + genesis guard (file name kept from the r1006 version). The vendored book is the
// TOK1B book since 2026-12-11: the constant R1007 below is kept as the name of "the book genesis"
// and holds the TOK1B hash, and r1007 itself is now another network on the same chain id.
//
// Earlier header (r1007):
//
// r1005, r1006 and r1007 share chain id 40204, so a chain-id check cannot tell
// them apart. The vendored book is citrate-chain's root book
// `contracts/addresses/40204.json` (r1007 today); `src/generated/network.json`
// carries its block-0 hash, confirmed by `R1007_GENESIS` in citrate-chain
// core/consensus/src/hardening.rs. MarketplaceClient reads block 0 before
// it reads the book's contracts and refuses another network.

import { describe, expect, test, vi } from 'vitest';
import type { Address, PublicClient } from 'viem';

import { MarketplaceClient } from '../src/client.js';
import { EXPECTED_GENESIS_HASH, TESTNET_ADDRESSES } from '../src/contracts.js';
import * as sdk from '../src/index.js';
import canonical from '../src/generated/addresses.json';
import { MarketplaceError } from '../src/types.js';

const R1007 = '0xe369690404ecbcaeeeca7e9706ee0398e25c8d35e49c9752ff3fa94fdcdff82e'; // the book genesis (TOK1B)
const R1007_RETIRED = '0xcf68634502b4fca1e977ac8dd35aa006bb40c04208d5cd55f1c2b508bba96631';
const R1006 = '0xa3651a272fe411948cbb4cf7cca4cee44be4248d32ab4376cea7636821c6cdd4';
const R1005 = '0x1dcfc4909dd9fdcb0f03c823d627e4b2032cc86bef5fc4561030d6c64b9775f1';
const MODEL_HASH = ('0x' + 'ab'.repeat(32)) as `0x${string}`;

// TOK1B has no pricing oracle, compute marketplace, credit gateway or training pool, so a client
// built from the book alone refuses those calls (test/tok1b-network.test.ts). The mechanics
// below are pinned with caller-supplied addresses for the four absent contracts.
const FULL = {
  ...TESTNET_ADDRESSES,
  pricingOracle: ('0x' + 'c1'.repeat(20)) as Address,
  computeMarketplace: ('0x' + 'c2'.repeat(20)) as Address,
  bulkComputeGateway: ('0x' + 'c3'.repeat(20)) as Address,
  computePoolTraining: ('0x' + 'c4'.repeat(20)) as Address,
};
/** A client that reads the book's genesis check with every address present. */
const bookClient = (publicClient: PublicClient) =>
  new MarketplaceClient({ publicClient, addresses: FULL, expectedGenesisHash: R1007 });

describe('vendored book is the TOK1B book (r1007 is now another network)', () => {
  test('exports the TOK1B genesis hash', () => {
    expect(EXPECTED_GENESIS_HASH).toBe(R1007);
    expect((sdk as Record<string, unknown>).EXPECTED_GENESIS_HASH).toBe(R1007);
    expect(EXPECTED_GENESIS_HASH).not.toBe(R1007_RETIRED);
  });

  test('no marketplace contract points at an r1007 address', () => {
    expect(TESTNET_ADDRESSES.computeMarketplace).toBeNull();
    expect(TESTNET_ADDRESSES.bulkComputeGateway).toBeNull();
    expect(TESTNET_ADDRESSES.inferenceRouter?.toLowerCase()).not.toBe('0x165b811cdf1edd330d3ed77b87da38e9e0c9bd0f');
    expect('aaStack' in canonical).toBe(false);
  });

  test('drops contracts retired at r1006 and the r1007 post-genesis contracts, leaks no r1005, r1006 or r1007 post-genesis address', () => {
    const names = Object.keys(canonical.contracts);
    for (const gone of ['LiquidStakingPool', 'CitAgentTimelock', 'DefensePrimeComplianceRegistry', 'TenantHierarchy']) {
      expect(names).not.toContain(gone);
    }
    const blob = JSON.stringify(canonical).toLowerCase();
    for (const dead of ['0x9ac05ad6', '0x804a8021', '0xf8ad11f6', '0x73270e98', '0xa96a891b', '0x42ae16da',
      '0xe1c16749', '0xb0772491', '0x82224833', '0xf2359912', '0x5924d1d3', '0xabfe0c9d', '0x92f2bc7e']) {
      expect(blob).not.toContain(dead);
    }
  });
});

function chain(genesis: string | null | 'throw') {
  const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
    if (genesis === 'throw') throw new Error('RPC down');
    // X21: estimateCost reads the block that last updated each oracle price
    // track (block 7 here, since every read returns 7n), mined now.
    if (blockNumber !== 0n) return { hash: genesis, number: blockNumber, timestamp: BigInt(Math.floor(Date.now() / 1000)) };
    return genesis === null ? null : { hash: genesis, number: 0n };
  });
  const readContract = vi.fn(async () => 7n);
  return { publicClient: { getBlock, readContract } as unknown as PublicClient, getBlock, readContract };
}

const estimate = (c: MarketplaceClient) =>
  c.estimateCost({ modelHash: MODEL_HASH, inputTokens: 1n, outputTokens: 1n, tier: 0 });

describe('MarketplaceClient refuses an RPC on another genesis', () => {
  test('r1006 node: wrong_network naming both hashes, no contract read', async () => {
    const m = chain(R1006);
    const c = bookClient(m.publicClient);
    const err = await estimate(c).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarketplaceError);
    expect((err as MarketplaceError).code).toBe('wrong_network');
    expect((err as Error).message).toContain(R1006);
    expect((err as Error).message).toContain(R1007);
    expect(m.readContract).not.toHaveBeenCalled();
  });

  test.each([
    ['listProviders', (c: MarketplaceClient) => c.listProviders(MODEL_HASH)],
    ['getCreditBalance', (c: MarketplaceClient) => c.getCreditBalance(('0x' + '11'.repeat(20)) as Address)],
    ['fetchCreditsLogs', (c: MarketplaceClient) => c.fetchCreditsLogs(('0x' + '11'.repeat(20)) as Address, 0n, 'latest')],
    ['minPurchaseUsd', (c: MarketplaceClient) => c.minPurchaseUsd()],
    ['getProviderProfile', (c: MarketplaceClient) => c.getProviderProfile(('0x' + '11'.repeat(20)) as Address)],
  ])('%s refuses an r1005 node', async (_name, call) => {
    const m = chain(R1006);
    const c = bookClient(m.publicClient);
    await expect(call(c)).rejects.toMatchObject({ code: 'wrong_network' });
    expect(m.readContract).not.toHaveBeenCalled();
  });

  test('book-genesis node: reads go through and block 0 is read once', async () => {
    const m = chain(R1007.toUpperCase().replace('0X', '0x'));
    const c = bookClient(m.publicClient);
    await expect(estimate(c)).resolves.toBe(7n);
    await expect(estimate(c)).resolves.toBe(7n);
    // Block 0 once; the other getBlock calls are X21's per-call freshness reads.
    expect(m.getBlock.mock.calls.filter(([a]) => a.blockNumber === 0n)).toHaveLength(1);
  });

  test.each([[null], ['throw']] as const)('fails closed when block 0 is %s', async (g) => {
    const m = chain(g);
    const c = bookClient(m.publicClient);
    await expect(estimate(c)).rejects.toMatchObject({ code: 'wrong_network' });
  });

  test('a failed check is not cached as success', async () => {
    const m = chain(R1006);
    const c = bookClient(m.publicClient);
    await expect(estimate(c)).rejects.toMatchObject({ code: 'wrong_network' });
    await expect(estimate(c)).rejects.toMatchObject({ code: 'wrong_network' });
    expect(m.getBlock).toHaveBeenCalledTimes(2);
  });

  test('caller-supplied addresses skip the check unless a genesis is given; null opts out', async () => {
    const own = { ...FULL };
    const m1 = chain(R1006);
    await expect(estimate(new MarketplaceClient({ publicClient: m1.publicClient, addresses: own }))).resolves.toBe(7n);
    // No block-0 (genesis) read; X21's freshness read of block 7 is not a genesis check.
    expect(m1.getBlock.mock.calls.filter(([a]) => a.blockNumber === 0n)).toHaveLength(0);
    const m2 = chain(R1006);
    await expect(
      estimate(new MarketplaceClient({ publicClient: m2.publicClient, addresses: own, expectedGenesisHash: R1007 })),
    ).rejects.toMatchObject({ code: 'wrong_network' });
    const m3 = chain(R1006);
    await expect(estimate(new MarketplaceClient({ publicClient: m3.publicClient, addresses: FULL, expectedGenesisHash: null }))).resolves.toBe(7n);
  });

  test('rejects a malformed expectedGenesisHash', () => {
    const m = chain(R1007);
    expect(() => new MarketplaceClient({ publicClient: m.publicClient, expectedGenesisHash: '0x12' })).toThrow(/expectedGenesisHash/);
  });
});
