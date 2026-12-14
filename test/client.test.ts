// MarketplaceClient tests using a hand-rolled mock PublicClient.
// Verifies the wiring: each high-level method calls the right
// contract + function with the right args and assembles the right
// shape. Live-chain integration is exercised by Rust gateway tests
// (gateway/tests/http_queries_wiring.rs) — the SDK only owns the
// translation layer.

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

type ReadCall = { address: Address; functionName: string; args?: readonly unknown[] };

function mockClient(reads: Record<string, unknown> | ((c: ReadCall) => unknown)) {
  const calls: ReadCall[] = [];
  const readContract = vi.fn(async (params: ReadCall) => {
    calls.push(params);
    if (typeof reads === 'function') return reads(params);
    return reads[params.functionName];
  });
  // Block 0 of the network the vendored book is for (the client checks it first).
  // X21: any other block is the one that last updated an oracle price track,
  // mined now, so estimateCost's freshness check passes.
  const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) =>
    blockNumber === 0n
      ? { hash: EXPECTED_GENESIS_HASH, number: 0n }
      : { hash: EXPECTED_GENESIS_HASH, number: blockNumber, timestamp: BigInt(Math.floor(Date.now() / 1000)) },
  );
  return {
    publicClient: { readContract, getBlock } as unknown as PublicClient,
    calls,
    readContract,
  };
}

const MODEL_HASH: Hex = ('0x' + 'ab'.repeat(32)) as Hex;

describe('resolveModelHash', () => {
  test('accepts a pinned 64-hex hash', () => {
    const m = mockClient({});
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    expect(c.resolveModelHash(MODEL_HASH)).toBe(MODEL_HASH.toLowerCase());
  });

  test('rejects bare names', () => {
    const m = mockClient({});
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    expect(() => c.resolveModelHash('llama-3.1-8b')).toThrow(MarketplaceError);
  });
});

describe('listProviders', () => {
  test('routes to InferenceRouter and filters inactive', async () => {
    const a1 = ('0x' + '11'.repeat(20)) as Address;
    const a2 = ('0x' + '22'.repeat(20)) as Address;
    const m = mockClient((call) => {
      if (call.functionName === 'getProviders') return [a1, a2];
      if (call.functionName === 'getProviderInfo') {
        const addr = (call.args?.[0] ?? '') as Address;
        if (addr === a1) return ['http://a1/infer', 100n, 0n, 5n, true];
        if (addr === a2) return ['http://a2/infer', 200n, 0n, 9n, false]; // inactive
      }
      return null;
    });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    const providers = await c.listProviders(MODEL_HASH);
    expect(providers).toHaveLength(1);
    expect(providers[0].address).toBe(a1);
    expect(providers[0].endpoint).toBe('http://a1/infer');
    expect(providers[0].stake).toBe(100n);
    // First call is getProviders, then per-address getProviderInfo.
    expect(m.calls[0].functionName).toBe('getProviders');
    expect(m.calls[0].address).toBe(TESTNET_ADDRESSES.inferenceRouter);
  });

  test('surfaces RPC failure as MarketplaceError', async () => {
    const m = mockClient((call) => {
      if (call.functionName === 'getProviders') {
        throw new Error('RPC down');
      }
      return null;
    });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    await expect(c.listProviders(MODEL_HASH)).rejects.toThrow(/chain_unavailable|RPC down/);
  });

  test('one bad provider does not sink the list', async () => {
    const a1 = ('0x' + '11'.repeat(20)) as Address;
    const a2 = ('0x' + '22'.repeat(20)) as Address;
    const m = mockClient((call) => {
      if (call.functionName === 'getProviders') return [a1, a2];
      if (call.functionName === 'getProviderInfo') {
        const addr = (call.args?.[0] ?? '') as Address;
        if (addr === a1) throw new Error('eth_call reverted');
        if (addr === a2) return ['http://a2/infer', 50n, 0n, 1n, true];
      }
      return null;
    });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    const providers = await c.listProviders(MODEL_HASH);
    expect(providers).toHaveLength(1);
    expect(providers[0].address).toBe(a2);
  });
});

describe('estimateCost', () => {
  test('forwards args to ComputePricingOracle.estimateJobCost', async () => {
    const m = mockClient({ estimateJobCost: 42n, lastComputeUpdateBlock: 9n, lastSaltUpdateBlock: 9n });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    const cost = await c.estimateCost({
      modelHash: MODEL_HASH,
      inputTokens: 100n,
      outputTokens: 200n,
      tier: 1,
    });
    expect(cost).toBe(42n);
    // X21: the two per-track freshness reads come first; the price is last.
    expect(m.calls.map((c) => c.functionName)).toEqual([
      'lastComputeUpdateBlock',
      'lastSaltUpdateBlock',
      'estimateJobCost',
    ]);
    const price = m.calls[2];
    expect(price.address).toBe(FULL.pricingOracle);
    expect(price.args).toEqual([MODEL_HASH, 100n, 200n, 1]);
  });
});

describe('getCreditBalance', () => {
  test('returns 0n when bulkComputeGateway address is zero', async () => {
    const m = mockClient({});
    // Explicit zero override (the default is now the live deployment).
    const c = new MarketplaceClient({
      publicClient: m.publicClient,
      addresses: {
        ...TESTNET_ADDRESSES,
        bulkComputeGateway: ('0x' + '00'.repeat(20)) as Address,
      },
    });
    const out = await c.getCreditBalance(('0x' + 'ab'.repeat(20)) as Address);
    expect(out).toBe(0n);
    expect(m.calls).toHaveLength(0); // never hit the chain
  });

  test('forwards to BulkComputeGateway.getCreditBalance when configured', async () => {
    const m = mockClient({ getCreditBalance: 1_000_000_000_000_000_000n });
    const c = new MarketplaceClient({
      publicClient: m.publicClient,
      addresses: {
        modelRegistry: '0x' + 'aa'.repeat(20) as Address,
        pricingOracle: '0x' + 'bb'.repeat(20) as Address,
        inferenceRouter: '0x' + 'cc'.repeat(20) as Address,
        computeMarketplace: '0x' + 'dd'.repeat(20) as Address,
        bulkComputeGateway: '0x' + 'ee'.repeat(20) as Address,
      },
    });
    const out = await c.getCreditBalance(('0x' + 'ab'.repeat(20)) as Address);
    expect(out).toBe(1_000_000_000_000_000_000n);
    expect(m.calls[0].functionName).toBe('getCreditBalance');
    expect(m.calls[0].address).toBe(('0x' + 'ee'.repeat(20)) as Address);
  });

  test('rejects malformed institution addresses', async () => {
    const m = mockClient({});
    const c = new MarketplaceClient({
      publicClient: m.publicClient,
      addresses: {
        modelRegistry: '0x' + 'aa'.repeat(20) as Address,
        pricingOracle: '0x' + 'bb'.repeat(20) as Address,
        inferenceRouter: '0x' + 'cc'.repeat(20) as Address,
        computeMarketplace: '0x' + 'dd'.repeat(20) as Address,
        bulkComputeGateway: '0x' + 'ee'.repeat(20) as Address,
      },
    });
    await expect(
      c.getCreditBalance('not-an-address' as Address),
    ).rejects.toThrow(MarketplaceError);
  });
});

describe('getProviderProfile', () => {
  test('returns null for unregistered address', async () => {
    const a = ('0x' + '99'.repeat(20)) as Address;
    const m = mockClient({
      getProvider: {
        isRegistered: false,
        stake: 0n,
        totalJobsCompleted: 0n,
        totalJobsFailed: 0n,
        reputationScore: 0n,
        currentActiveJobs: 0n,
        maxConcurrentJobs: 0n,
      },
    });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    expect(await c.getProviderProfile(a)).toBeNull();
  });

  test('returns full profile for registered address', async () => {
    const a = ('0x' + 'ab'.repeat(20)) as Address;
    const m = mockClient({
      getProvider: {
        isRegistered: true,
        stake: 1000n,
        totalJobsCompleted: 10n,
        totalJobsFailed: 1n,
        reputationScore: 9500n,
        currentActiveJobs: 2n,
        maxConcurrentJobs: 10n,
      },
    });
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    const profile = await c.getProviderProfile(a);
    expect(profile).not.toBeNull();
    expect(profile!.stake).toBe(1000n);
    expect(profile!.reputationScore).toBe(9500n);
  });

  test('rejects malformed addresses', async () => {
    const m = mockClient({});
    const c = new MarketplaceClient({ publicClient: m.publicClient, addresses: FULL, expectedGenesisHash: EXPECTED_GENESIS_HASH });
    await expect(c.getProviderProfile('not-an-address' as Address)).rejects.toThrow(MarketplaceError);
  });
});
