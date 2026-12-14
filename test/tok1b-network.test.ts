// TOK1B address book + "not on this network" refusals.
//
// Since 2026-12-11 the live network on chain id 40204 is TOK1B (block 0 0xe3696904...f82e). Its
// book (citrate-chain contracts/addresses/40204.json, bookKind "tok1b") has ModelRegistry and
// InferenceRouter. It has no ComputePricingOracle, ComputeMarketplace, BulkComputeGateway or
// ComputePoolTraining. A client method that needs one of those refuses with
// NotOnThisNetworkError before any RPC call. It never falls back to an address of an earlier
// network, and it never answers with a placeholder value.

import { describe, expect, test, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Address, PublicClient } from 'viem';

import { MarketplaceClient } from '../src/client.js';
import {
  ABSENT_ON_THIS_NETWORK,
  EXPECTED_GENESIS_HASH,
  TESTNET_ADDRESSES,
  defaultAddresses,
} from '../src/contracts.js';
import * as sdk from '../src/index.js';
import canonical from '../src/generated/addresses.json';
import network from '../src/generated/network.json';
import { MarketplaceError, NotOnThisNetworkError } from '../src/types.js';

const TOK1B = '0xe369690404ecbcaeeeca7e9706ee0398e25c8d35e49c9752ff3fa94fdcdff82e';
const R1007 = '0xcf68634502b4fca1e977ac8dd35aa006bb40c04208d5cd55f1c2b508bba96631';
const MODEL_HASH = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
const WHO = ('0x' + '11'.repeat(20)) as Address;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHAIN = process.env.CITRATE_CHAIN_DIR ?? resolve(ROOT, '..', 'citrate-chain');
const ROOT_BOOK = 'contracts/addresses/40204.json';
const HARDENING = 'core/consensus/src/hardening.rs';
const CUT = 'core/consensus/src/tok1b_cut.rs';
const haveChain = [ROOT_BOOK, HARDENING, CUT].every((p) => existsSync(join(CHAIN, p)));

describe('vendored book is the TOK1B book', () => {
  test('network.json carries the TOK1B genesis, confirmed by the network cut source', () => {
    expect(network.chainId).toBe(40204);
    expect(network.genesisHash).toBe(TOK1B);
    expect((network as { bookKind?: string }).bookKind).toBe('tok1b');
    expect(network.book).toBe(`citrate-chain/${ROOT_BOOK}`);
    expect(network.genesisSource).toBe(`citrate-chain/${CUT} GENESIS`);
    expect(EXPECTED_GENESIS_HASH).toBe(TOK1B);
    expect(EXPECTED_GENESIS_HASH).not.toBe(R1007);
    expect((canonical as { genesisHash?: string }).genesisHash).toBe(TOK1B);
  });

  test('the two contracts that are on TOK1B come from the book', () => {
    expect(TESTNET_ADDRESSES.modelRegistry).toBe('0xffaaff22a2383839ae7d7ba5e8d08c192453e5ca');
    expect(TESTNET_ADDRESSES.inferenceRouter).toBe('0x9f150242f2788d5bdea92fa61e934785574ba649');
    const contracts = canonical.contracts as Record<string, string>;
    expect(TESTNET_ADDRESSES.modelRegistry).toBe(contracts.ModelRegistry);
    expect(TESTNET_ADDRESSES.inferenceRouter).toBe(contracts.InferenceRouter);
    expect(Object.keys(contracts)).toHaveLength(36);
  });

  test('the four contracts that are not on TOK1B are null, not an old or zero address', () => {
    expect(TESTNET_ADDRESSES.pricingOracle).toBeNull();
    expect(TESTNET_ADDRESSES.computeMarketplace).toBeNull();
    expect(TESTNET_ADDRESSES.bulkComputeGateway).toBeNull();
    expect(TESTNET_ADDRESSES.computePoolTraining).toBeNull();
    expect(defaultAddresses()).toEqual(TESTNET_ADDRESSES);
    expect([...ABSENT_ON_THIS_NETWORK].sort()).toEqual(
      ['bulkComputeGateway', 'computeMarketplace', 'computePoolTraining', 'pricingOracle'],
    );
    const names = Object.keys(canonical.contracts);
    for (const gone of ['ComputePricingOracle', 'ComputeMarketplace', 'BulkComputeGateway', 'ComputePoolTraining']) {
      expect(names).not.toContain(gone);
    }
  });

  test('the book carries no r1007 address and no aaStack section', () => {
    const blob = JSON.stringify(canonical).toLowerCase();
    // r1007: marketplace, router, gateway, wallet factory, pricing oracle (prefixes), and its genesis.
    for (const dead of ['0x2fec2ac1', '0x165b811c', '0x37a9dec7', '0x6ee3b590', R1007]) {
      expect(blob).not.toContain(dead);
    }
    expect('aaStack' in canonical).toBe(false);
  });
});

function chain(genesis: string = TOK1B) {
  const getBlock = vi.fn(async () => ({ hash: genesis, number: 0n, timestamp: BigInt(Math.floor(Date.now() / 1000)) }));
  const readContract = vi.fn(async () => [] as unknown);
  const getLogs = vi.fn(async () => []);
  const publicClient = { getBlock, readContract, getLogs } as unknown as PublicClient;
  return { publicClient, getBlock, readContract, getLogs };
}

async function refusal(p: Promise<unknown>): Promise<NotOnThisNetworkError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(NotOnThisNetworkError);
  expect(err).toBeInstanceOf(MarketplaceError);
  expect((err as NotOnThisNetworkError).code).toBe('not_on_this_network');
  expect((err as NotOnThisNetworkError).name).toBe('NotOnThisNetworkError');
  return err as NotOnThisNetworkError;
}

describe('MarketplaceClient with the TOK1B book defaults', () => {
  test('listProviders reads the InferenceRouter of the book after the genesis check', async () => {
    const c = chain();
    const client = new MarketplaceClient({ publicClient: c.publicClient });
    await expect(client.listProviders(MODEL_HASH)).resolves.toEqual([]);
    expect(c.getBlock).toHaveBeenCalledTimes(1);
    expect((c.readContract.mock.calls[0] as unknown as [{ address: string }])[0].address).toBe(
      TESTNET_ADDRESSES.inferenceRouter,
    );
  });

  test('estimateCost refuses: no pricing oracle on this network, and no RPC call is made', async () => {
    const c = chain();
    const client = new MarketplaceClient({ publicClient: c.publicClient });
    const err = await refusal(client.estimateCost({ modelHash: MODEL_HASH, inputTokens: 1n, outputTokens: 1n, tier: 0 }));
    expect(err.message).toContain('ComputePricingOracle is not on this network');
    expect(err.message).toContain(TOK1B);
    expect(err.contract).toBe('ComputePricingOracle');
    expect(c.getBlock).not.toHaveBeenCalled();
    expect(c.readContract).not.toHaveBeenCalled();
  });

  test('getProviderProfile refuses: no compute marketplace on this network', async () => {
    const c = chain();
    const client = new MarketplaceClient({ publicClient: c.publicClient });
    const err = await refusal(client.getProviderProfile(WHO));
    expect(err.contract).toBe('ComputeMarketplace');
    expect(c.getBlock).not.toHaveBeenCalled();
    expect(c.readContract).not.toHaveBeenCalled();
  });

  test('credit reads refuse instead of answering 0, an empty list or a default minimum', async () => {
    const c = chain();
    const client = new MarketplaceClient({ publicClient: c.publicClient });
    for (const p of [client.getCreditBalance(WHO), client.fetchCreditsLogs(WHO, 'earliest', 'latest'), client.minPurchaseUsd()]) {
      const err = await refusal(p);
      expect(err.contract).toBe('BulkComputeGateway');
    }
    expect(c.getBlock).not.toHaveBeenCalled();
    expect(c.readContract).not.toHaveBeenCalled();
    expect(c.getLogs).not.toHaveBeenCalled();
  });

  test('a caller on a network that has the contracts passes its own addresses and is not refused', async () => {
    const c = chain();
    const mine = {
      modelRegistry: ('0x' + 'a1'.repeat(20)) as Address,
      pricingOracle: ('0x' + 'a2'.repeat(20)) as Address,
      inferenceRouter: ('0x' + 'a3'.repeat(20)) as Address,
      computeMarketplace: ('0x' + 'a4'.repeat(20)) as Address,
      bulkComputeGateway: ('0x' + 'a5'.repeat(20)) as Address,
      computePoolTraining: ('0x' + 'a6'.repeat(20)) as Address,
    };
    c.readContract.mockResolvedValue(7n as unknown as never);
    const client = new MarketplaceClient({ publicClient: c.publicClient, addresses: mine });
    await expect(client.getCreditBalance(WHO)).resolves.toBe(7n);
    expect((c.readContract.mock.calls[0] as unknown as [{ address: string }])[0].address).toBe(mine.bulkComputeGateway);
  });

  test('the error is exported from the package root', () => {
    expect((sdk as Record<string, unknown>).NotOnThisNetworkError).toBe(NotOnThisNetworkError);
    expect((sdk as Record<string, unknown>).ABSENT_ON_THIS_NETWORK).toBe(ABSENT_ON_THIS_NETWORK);
  });
});

function fakeChain(rootBook: string, cut?: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'mkt-tok1b-'));
  mkdirSync(join(dir, 'contracts/addresses'), { recursive: true });
  mkdirSync(join(dir, 'core/consensus/src'), { recursive: true });
  writeFileSync(join(dir, HARDENING), readFileSync(join(CHAIN, HARDENING), 'utf8'));
  if (cut !== null) writeFileSync(join(dir, CUT), cut ?? readFileSync(join(CHAIN, CUT), 'utf8'));
  writeFileSync(join(dir, ROOT_BOOK), rootBook);
  return dir;
}

const check = (chainDir: string) =>
  spawnSync(process.execPath, ['scripts/sync-addresses.mjs', '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, CITRATE_CHAIN_DIR: chainDir },
  });

describe('sync-addresses reads the TOK1B root book', () => {
  test.skipIf(!haveChain)('--check passes against the chain checkout and fails when the root book moves', () => {
    const real = readFileSync(join(CHAIN, ROOT_BOOK), 'utf8');
    const ok = check(fakeChain(real));
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    const moved = JSON.parse(real);
    moved.contracts.InferenceRouter = '0x' + '1'.repeat(40);
    const r = check(fakeChain(JSON.stringify(moved, null, 2) + '\n'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/OUT OF SYNC/);
  });

  test.skipIf(!haveChain)('refuses a tok1b book the network cut source does not confirm', () => {
    const book = JSON.parse(readFileSync(join(CHAIN, ROOT_BOOK), 'utf8'));
    const other = { ...book, genesisHash: '0x' + '9'.repeat(64) };
    const r = check(fakeChain(JSON.stringify(other, null, 2) + '\n'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/is not the GENESIS constant/);
    const noCut = check(fakeChain(JSON.stringify(book, null, 2) + '\n', null));
    expect(noCut.status).toBe(1);
    expect(noCut.stderr).toMatch(/tok1b_cut\.rs/);
  });

  test.skipIf(!haveChain)('refuses a placeholder tok1b book, an unknown bookKind and a tok1b book with an aaStack section', () => {
    const book = JSON.parse(readFileSync(join(CHAIN, ROOT_BOOK), 'utf8'));
    for (const [bad, why] of [
      [{ ...book, placeholder: true }, /placeholder/],
      [{ ...book, bookKind: 'tok2' }, /bookKind/],
      [{ ...book, aaStack: { EntryPoint: book.contracts.EntryPoint } }, /aaStack/],
    ] as const) {
      const r = check(fakeChain(JSON.stringify(bad, null, 2) + '\n'));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(why);
    }
  });
});
