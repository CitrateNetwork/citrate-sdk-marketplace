import { describe, expect, it } from 'vitest';
import { allocateContributionPool, type ContributionShare } from '../src/index.js';

const share = (recipientId: string, basisPoints: number): ContributionShare => ({ recipientId, basisPoints });

describe('contributor pool allocation', () => {
  it('assigns the residue by largest fractional remainder before considering IDs', () => {
    const canonical = [share('alice', 2_000), share('ben', 3_000), share('cleo', 5_000)];
    expect(allocateContributionPool(2n, canonical)).toEqual([
      { ...canonical[0], minorUnits: 0n },
      { ...canonical[1], minorUnits: 1n },
      { ...canonical[2], minorUnits: 1n },
    ]);
  });

  it('breaks equal residues by canonical recipient ID without depending on input order', () => {
    const canonical = [share('alice', 3_333), share('ben', 3_333), share('cleo', 3_334)];
    const rotated = [canonical[1], canonical[2], canonical[0]];
    const quote = allocateContributionPool(2n, rotated);
    expect(quote).toEqual([
      { ...canonical[0], minorUnits: 1n },
      { ...canonical[1], minorUnits: 0n },
      { ...canonical[2], minorUnits: 1n },
    ]);
    expect(allocateContributionPool(2n, canonical)).toEqual(quote);
    expect(allocateContributionPool(2n, [...canonical].reverse())).toEqual(quote);
  });

  it('conserves minor units and stays within one minor unit of each quota across generated cases', () => {
    for (const total of [0n, 1n, 17n, 1_000n, (1n << 256n) - 1n]) {
      for (let left = 1; left <= 9_998; left += 337) {
        const right = Math.floor((10_000 - left) / 2);
        const shares = [share('one', left), share('two', right), share('three', 10_000 - left - right)];
        const quote = allocateContributionPool(total, shares);
        expect(quote.reduce((sum, row) => sum + row.minorUnits, 0n)).toBe(total);
        for (const row of quote) {
          const roundingDelta = row.minorUnits * 10_000n - total * BigInt(row.basisPoints);
          expect(roundingDelta > -10_000n && roundingDelta < 10_000n).toBe(true);
        }
        expect(allocateContributionPool(total, [shares[2], shares[1], shares[0]])).toEqual(quote);
      }
    }
  });

  it('accepts a single recipient and leaves no mutable references to the supplied shares', () => {
    const input = [{ recipientId: 'sole', basisPoints: 10_000 }];
    const quote = allocateContributionPool(42n, input);
    expect(quote).toEqual([{ recipientId: 'sole', basisPoints: 10_000, minorUnits: 42n }]);
    expect(Object.isFrozen(quote)).toBe(true);
    expect(Object.isFrozen(quote[0])).toBe(true);
    input[0].recipientId = 'another';
    expect(quote[0].recipientId).toBe('sole');
  });

  it('rejects duplicate or non-canonical recipient IDs, including ambiguous spellings', () => {
    expect(() => allocateContributionPool(1n, [share('alice', 5_000), share('alice', 5_000)])).toThrow(/Duplicate/);
    for (const id of ['', 'Alice', 'alice ', 'alice\n', 'álîce', '__proto__', 'a'.repeat(129)]) {
      expect(() => allocateContributionPool(1n, [share(id, 10_000)])).toThrow(/Invalid canonical recipient/);
    }
  });

  it('rejects invalid amounts and incomplete, overcommitted, or malformed shares', () => {
    expect(() => allocateContributionPool(-1n, [share('alice', 10_000)])).toThrow(/nonnegative bigint/);
    expect(() => allocateContributionPool(1 as unknown as bigint, [share('alice', 10_000)])).toThrow(/nonnegative bigint/);
    expect(() => allocateContributionPool(1n, [])).toThrow(/1 to 10,000 shares/);
    expect(() => allocateContributionPool(1n, [share('alice', 9_999)])).toThrow(/must total/);
    expect(() => allocateContributionPool(1n, [share('alice', 10_000), share('bob', 1)])).toThrow(/must total/);
    for (const points of [-1, 0, 0.5, Infinity, NaN, 10_001]) {
      expect(() => allocateContributionPool(1n, [share('alice', points)])).toThrow(/integer from 1 to 10,000/);
    }
    expect(() => allocateContributionPool(1n, Array<ContributionShare>(1))).toThrow(/Invalid canonical recipient/);
  });
});
