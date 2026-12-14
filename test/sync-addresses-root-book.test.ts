// The vendored book must follow citrate-chain's ROOT book (contracts/addresses/<chain id>.json,
// the live network) and that book's own genesisHash, not a per-release book. A sync that reads
// contracts/addresses/r1006/40204.json keeps matching r1006 after the chain moves to r1007, so
// its drift gate stays green at the cut (fed#552, ADDRESS_PROPAGATION.md gap 3).
//
// Since 2026-12-11 the root book is the TOK1B book (bookKind "tok1b"), confirmed by
// core/consensus/src/tok1b_cut.rs.
//
// These tests run scripts/sync-addresses.mjs --check against a temp copy of the chain inputs.
// Nothing reaches the network.

import { describe, expect, test } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import network from '../src/generated/network.json';
import canonical from '../src/generated/addresses.json';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHAIN = process.env.CITRATE_CHAIN_DIR ?? resolve(ROOT, '..', 'citrate-chain');
const ID = canonical.chainId;
const ROOT_BOOK = `contracts/addresses/${ID}.json`;
// The last root book of the earlier shape (own aaStack section, genesis confirmed by an
// R<n>_GENESIS constant). The live root book is a tok1b book; the R<n>_GENESIS rules below are
// pinned on this archived copy, and test/tok1b-network.test.ts pins the tok1b rules.
const R1007_ROOT_BOOK = `contracts/addresses/r1007/${ID}.root.json`;
const HARDENING = 'core/consensus/src/hardening.rs';
const CUT = 'core/consensus/src/tok1b_cut.rs';
const haveChain = [ROOT_BOOK, R1007_ROOT_BOOK, HARDENING, CUT].every((p) => existsSync(join(CHAIN, p)));

function fakeChain(rootBook: string, hardening?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'mkt-chain-'));
  mkdirSync(join(dir, 'contracts/addresses'), { recursive: true });
  mkdirSync(join(dir, 'core/consensus/src'), { recursive: true });
  copyFileSync(join(CHAIN, CUT), join(dir, CUT));
  writeFileSync(join(dir, HARDENING), hardening ?? readFileSync(join(CHAIN, HARDENING), 'utf8'));
  writeFileSync(join(dir, ROOT_BOOK), rootBook);
  return dir;
}

const check = (chainDir: string) =>
  spawnSync(process.execPath, ['scripts/sync-addresses.mjs', '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, CITRATE_CHAIN_DIR: chainDir },
  });

describe('the vendored book is the root book', () => {
  test('network.json names the root book and carries its genesisHash', () => {
    expect(network.book).toBe(`citrate-chain/${ROOT_BOOK}`);
    expect(network.genesisHash).toBe((canonical as { genesisHash?: string }).genesisHash);
    expect(network.genesisSource).toBe(`citrate-chain/${CUT} GENESIS`);
  });

  test.skipIf(!haveChain)('--check fails when only the root book moved (the per-release copies are unchanged)', () => {
    const real = readFileSync(join(CHAIN, ROOT_BOOK), 'utf8');
    const moved = JSON.parse(real);
    moved.contracts.ModelRegistry = '0x' + '1'.repeat(40);
    const r = check(fakeChain(JSON.stringify(moved, null, 2) + '\n'));
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toMatch(/OUT OF SYNC/);
    expect(check(fakeChain(real)).status).toBe(0);
  });

  test.skipIf(!haveChain)('refuses an earlier-shape root book whose genesisHash no R<n>_GENESIS constant confirms', () => {
    const book = JSON.parse(readFileSync(join(CHAIN, R1007_ROOT_BOOK), 'utf8'));
    book.genesisHash = '0x' + '9'.repeat(64);
    const r = check(fakeChain(JSON.stringify(book, null, 2) + '\n'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no R<n>_GENESIS constant/);
  });

  test.skipIf(!haveChain)('an earlier-shape book on a new R<n>_GENESIS is followed with no code change (fake R1099 constant)', () => {
    const book = JSON.parse(readFileSync(join(CHAIN, R1007_ROOT_BOOK), 'utf8'));
    book.genesisHash = '0x' + '7'.repeat(64);
    const rs = readFileSync(join(CHAIN, HARDENING), 'utf8') + `\npub const R1099_GENESIS: [u8; 32] =\n    hex32("${'7'.repeat(64)}");\n`;
    const r = check(fakeChain(JSON.stringify(book, null, 2) + '\n', rs));
    // The committed copy is the TOK1B book, so the check must fail on drift, not on a refused genesis.
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/OUT OF SYNC/);
    expect(r.stderr).not.toMatch(/R<n>_GENESIS/);
  });

  test.skipIf(!haveChain)('the archived r1007 root book is refused as out of sync, never accepted as the live book', () => {
    const r = check(fakeChain(readFileSync(join(CHAIN, R1007_ROOT_BOOK), 'utf8')));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/OUT OF SYNC/);
  });
});
