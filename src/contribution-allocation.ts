const BASIS_POINT_TOTAL = 10_000;
const RECIPIENT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/u;

export interface ContributionShare {
  /** Canonical, lowercase marketplace recipient ID. Wallet and payment routing are separate. */
  readonly recipientId: string;
  readonly basisPoints: number;
}

export interface ContributionAllocation extends ContributionShare {
  readonly minorUnits: bigint;
}

/**
 * Reference allocation of a quoted contributor pool in one asset's minor units.
 * Positive basis-point shares must sum to 10,000. Largest fractional residues
 * get the leftover units, with ties broken by ascending ASCII recipient ID.
 * Results are frozen and ordered by recipient ID for stable comparisons.
 * This calculator conveys no authorization and does not create a financial record.
 */
export function allocateContributionPool(
  poolMinorUnits: bigint,
  shares: readonly ContributionShare[],
): readonly ContributionAllocation[] {
  if (typeof poolMinorUnits !== 'bigint' || poolMinorUnits < 0n) {
    throw new RangeError('The contributor pool must be a nonnegative bigint');
  }
  if (!Array.isArray(shares) || shares.length === 0 || shares.length > BASIS_POINT_TOTAL) {
    throw new RangeError('The allocation requires 1 to 10,000 shares');
  }

  const denominator = BigInt(BASIS_POINT_TOTAL);
  const recipients = new Set<string>();
  const portions: { recipientId: string; basisPoints: number; minorUnits: bigint; residue: bigint }[] = [];
  let basisPointSum = 0;
  let remainder = poolMinorUnits;

  for (const share of shares) {
    if (!share || typeof share.recipientId !== 'string' || !RECIPIENT_ID.test(share.recipientId)) {
      throw new TypeError('Invalid canonical recipient ID');
    }
    const { recipientId, basisPoints } = share;
    if (recipients.has(recipientId)) throw new RangeError('Duplicate recipient ID');
    if (!Number.isInteger(basisPoints) || basisPoints < 1 || basisPoints > BASIS_POINT_TOTAL) {
      throw new RangeError('Each basis-point share must be an integer from 1 to 10,000');
    }

    recipients.add(recipientId);
    basisPointSum += basisPoints;
    const numerator = poolMinorUnits * BigInt(basisPoints);
    const minorUnits = numerator / denominator;
    remainder -= minorUnits;
    portions.push({ recipientId, basisPoints, minorUnits, residue: numerator % denominator });
  }
  if (basisPointSum !== BASIS_POINT_TOTAL) throw new RangeError('Shares must total 10,000 basis points');

  const byRecipient = (a: ContributionShare, b: ContributionShare): number =>
    a.recipientId < b.recipientId ? -1 : a.recipientId > b.recipientId ? 1 : 0;
  portions.sort((a, b) => Number(b.residue - a.residue) || byRecipient(a, b));
  // With valid shares the leftover count is less than the number of recipients.
  for (const portion of portions.slice(0, Number(remainder))) portion.minorUnits += 1n;

  return Object.freeze(portions.sort(byRecipient).map(({ recipientId, basisPoints, minorUnits }) =>
    Object.freeze({ recipientId, basisPoints, minorUnits })));
}
