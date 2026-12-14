// MarketplaceClient — high-level, read-only-by-default client for
// browsing the marketplace. Wraps viem's PublicClient with typed
// helpers that match the SDK's hand-curated ABIs.
//
// Slice 1 scope:
//   - listProviders(modelHash): InferenceRouter.getProviders →
//                               getProviderInfo per address
//   - estimateCost(...): ComputePricingOracle.estimateJobCost
//   - getProviderProfile(addr): ComputeMarketplace.getProvider
//
// Slice 2 will add:
//   - postJob() write helper (needs WalletClient injection)
//   - watchJob(jobId): event subscription via viem's watchEvent

import { type Address, type Hex, type Log, type PublicClient, isAddress } from 'viem';

const purchasedEvent = {
  type: 'event',
  name: 'CreditsPurchased',
  inputs: [
    { name: 'institution', type: 'address', indexed: true },
    { name: 'stablecoin', type: 'address', indexed: true },
    { name: 'usdAmount', type: 'uint256', indexed: false },
    { name: 'creditsReceived', type: 'uint256', indexed: false },
    { name: 'purchaseIndex', type: 'uint256', indexed: false },
  ],
} as const;

const spentEvent = {
  type: 'event',
  name: 'CreditsSpent',
  inputs: [
    { name: 'institution', type: 'address', indexed: true },
    { name: 'spender', type: 'address', indexed: true },
    { name: 'creditAmount', type: 'uint256', indexed: false },
  ],
} as const;

import { bulkComputeGatewayAbi } from './abi/bulk-compute-gateway.js';
import { computeMarketplaceAbi } from './abi/compute-marketplace.js';
import { computePricingOracleAbi } from './abi/compute-pricing-oracle.js';
import { erc20Abi } from './abi/erc20.js';
import { inferenceRouterAbi } from './abi/inference-router.js';
import {
  EXPECTED_GENESIS_HASH,
  BOOK_NAMES,
  defaultAddresses,
  type MarketplaceAddressKey,
  type MarketplaceAddresses,
} from './contracts.js';
import {
  MarketplaceError,
  NotOnThisNetworkError,
  type ProviderInfo,
  type ProviderProfile,
  type VerificationTierValue,
} from './types.js';

export interface MarketplaceClientOptions {
  /// viem PublicClient already configured for the target chain.
  publicClient: PublicClient;
  /// Override deployed addresses; falls back to testnet defaults.
  addresses?: MarketplaceAddresses;
  /// Block-0 hash the chain must report before the client reads a contract.
  /// Defaults to the vendored book's genesis (`EXPECTED_GENESIS_HASH`, TOK1B today)
  /// when `addresses` is not given, and to no check when it is. `null` skips
  /// the check (a local dev chain).
  expectedGenesisHash?: string | null;
  /// X21: largest age in seconds of an oracle price `estimateCost` returns
  /// (a time bound, not a block count). Default
  /// `DEFAULT_ORACLE_STALENESS_SECONDS` (900). Must be a positive integer.
  oracleStalenessSeconds?: number;
}

/// X21 / oracle v2 ADR (fed#745) section 5: the staleness bound every oracle
/// consumer uses, in seconds (owner, 2026-11-30).
export const DEFAULT_ORACLE_STALENESS_SECONDS = 900;

const GENESIS_RE = /^0x[0-9a-f]{64}$/;

export class MarketplaceClient {
  readonly publicClient: PublicClient;
  readonly addresses: MarketplaceAddresses;
  private readonly expectedGenesis: string | null;
  private readonly oracleStalenessSeconds: bigint;
  private networkCheck: Promise<void> | null = null;

  constructor(opts: MarketplaceClientOptions) {
    this.publicClient = opts.publicClient;
    const bound = opts.oracleStalenessSeconds ?? DEFAULT_ORACLE_STALENESS_SECONDS;
    if (!Number.isSafeInteger(bound) || bound <= 0) {
      throw new MarketplaceError(
        `oracleStalenessSeconds must be a positive integer number of seconds, got ${String(bound)}`,
        'invalid_argument',
      );
    }
    this.oracleStalenessSeconds = BigInt(bound);
    this.addresses = opts.addresses ?? defaultAddresses();
    const given = opts.expectedGenesisHash;
    if (given === null) {
      this.expectedGenesis = null;
    } else if (given === undefined) {
      this.expectedGenesis = opts.addresses ? null : EXPECTED_GENESIS_HASH;
    } else {
      const v = String(given).toLowerCase();
      if (!GENESIS_RE.test(v)) {
        throw new MarketplaceError(
          `expectedGenesisHash must be a 0x-prefixed 32-byte hex hash or null, got ${String(given)}`,
          'invalid_argument',
        );
      }
      this.expectedGenesis = v;
    }
  }

  /**
   * The address for `key`, or throw `NotOnThisNetworkError` when the address
   * map has none (the contract is not on this network). Called before the
   * genesis check, so a refusal makes no RPC call. Data source: the vendored
   * book, or the caller's `addresses`.
   */
  private need(key: MarketplaceAddressKey): Address {
    const addr = this.addresses[key];
    if (addr === null || addr === undefined) {
      throw new NotOnThisNetworkError(BOOK_NAMES[key], this.expectedGenesis ?? EXPECTED_GENESIS_HASH);
    }
    return addr;
  }

  /**
   * Check that the chain's block 0 is the expected genesis (see
   * `expectedGenesisHash`). Runs once per client; a failure is not cached.
   * Called before every contract read. Throws MarketplaceError
   * `wrong_network` on another network or when block 0 cannot be read.
   *
   * Data source: `eth_getBlockByNumber(0)` via `publicClient.getBlock`.
   */
  verifyNetwork(): Promise<void> {
    const expected = this.expectedGenesis;
    if (expected === null) return Promise.resolve();
    if (!this.networkCheck) {
      this.networkCheck = this.checkGenesis(expected).catch((err: unknown) => {
        this.networkCheck = null;
        throw err;
      });
    }
    return this.networkCheck;
  }

  private async checkGenesis(expected: string): Promise<void> {
    let hash: string | undefined;
    try {
      const block = await this.publicClient.getBlock({ blockNumber: 0n });
      hash = typeof block?.hash === 'string' ? block.hash.toLowerCase() : undefined;
    } catch (cause) {
      throw new MarketplaceError(
        `cannot read block 0 to verify the network (${(cause as Error)?.message ?? cause}); ` +
          'refusing to read the vendored address book',
        'wrong_network',
        cause,
      );
    }
    if (!hash) {
      throw new MarketplaceError(
        'the RPC returned no block 0 hash; refusing to read the vendored address book',
        'wrong_network',
      );
    }
    if (hash !== expected) {
      throw new MarketplaceError(
        `the RPC is on another network: its block 0 is ${hash}, but this SDK's address book is for ` +
          `genesis ${expected}. Point the PublicClient at a node of that network, or pass ` +
          'expectedGenesisHash / addresses for yours.',
        'wrong_network',
      );
    }
  }

  /**
   * Resolve a model name to its on-chain `bytes32` hash.
   *
   * Slice 1: only accepts pinned hex hashes (`0x` + 64 hex chars).
   * Bare names require an off-chain index — the gateway has the same
   * v1 limitation. See `gateway/src/queries.rs::resolve_model_name`.
   */
  resolveModelHash(input: string): Hex {
    if (!/^0x[0-9a-fA-F]{64}$/.test(input)) {
      throw new MarketplaceError(
        `model name resolution requires a pinned 0x + 64 hex hash; got: ${input}`,
        'unsupported_model_name',
      );
    }
    return input.toLowerCase() as Hex;
  }

  /**
   * List active providers for a model. Returns the same shape as the
   * Rust gateway's `ChainQueries::list_providers`.
   */
  async listProviders(modelHash: Hex): Promise<ProviderInfo[]> {
    const inferenceRouter = this.need('inferenceRouter');
    await this.verifyNetwork();
    let addrs: readonly Address[];
    try {
      addrs = (await this.publicClient.readContract({
        address: inferenceRouter,
        abi: inferenceRouterAbi,
        functionName: 'getProviders',
        args: [modelHash],
      })) as readonly Address[];
    } catch (cause) {
      throw new MarketplaceError(
        `getProviders failed: ${(cause as Error).message ?? cause}`,
        'chain_unavailable',
        cause,
      );
    }

    const infos: ProviderInfo[] = [];
    for (const addr of addrs) {
      try {
        const tuple = (await this.publicClient.readContract({
          address: inferenceRouter,
          abi: inferenceRouterAbi,
          functionName: 'getProviderInfo',
          args: [addr],
        })) as readonly [string, bigint, bigint, bigint, boolean];
        const [endpoint, stake, currentLoad, totalInferences, isActive] = tuple;
        if (!isActive) continue;
        infos.push({ address: addr, endpoint, stake, currentLoad, totalInferences, isActive });
      } catch (cause) {
        // One bad provider doesn't sink the whole list — log and skip.
        // (Production may want to surface this; webapp can retry.)
        // eslint-disable-next-line no-console
        console.warn('getProviderInfo failed for', addr, cause);
      }
    }
    return infos;
  }

  /**
   * Price a job in grains (wei) via the pricing oracle. Mirrors
   * `gateway::TokenBasedPricing` semantics.
   *
   * X21: fails closed with MarketplaceError `price_unavailable` when either
   * price track `estimateJobCost` reads (compute and SALT) was never set by
   * a committee round or was last updated more than `oracleStalenessSeconds`
   * ago; the price is not read then. Show "price unavailable", never a
   * cached price.
   */
  async estimateCost(args: {
    modelHash: Hex;
    inputTokens: bigint;
    outputTokens: bigint;
    tier: VerificationTierValue;
  }): Promise<bigint> {
    const pricingOracle = this.need('pricingOracle');
    await this.verifyNetwork();
    await this.requireFreshPrice(pricingOracle);
    try {
      return (await this.publicClient.readContract({
        address: pricingOracle,
        abi: computePricingOracleAbi,
        functionName: 'estimateJobCost',
        args: [args.modelHash, args.inputTokens, args.outputTokens, args.tier],
      })) as bigint;
    } catch (cause) {
      throw new MarketplaceError(
        `estimateJobCost failed: ${(cause as Error).message ?? cause}`,
        'chain_unavailable',
        cause,
      );
    }
  }

  /**
   * X21: refuse unless both v1 price tracks were finalised by a committee
   * round, each at most `oracleStalenessSeconds` ago on this machine's clock.
   * Per track (the shared `lastUpdateBlock` lets one track refresh the
   * other) and in seconds (v1 `isPriceStale()` counts blocks).
   *
   * Data source: `ComputePricingOracle.lastComputeUpdateBlock()` /
   * `lastSaltUpdateBlock()` via eth_call, then `eth_getBlockByNumber` for
   * each block's timestamp.
   */
  private async requireFreshPrice(pricingOracle: Address): Promise<void> {
    const unavailable = (why: string, cause?: unknown) =>
      new MarketplaceError(`oracle price unavailable: ${why}`, 'price_unavailable', cause);
    const tracks: Array<[string, 'lastComputeUpdateBlock' | 'lastSaltUpdateBlock']> = [
      ['compute', 'lastComputeUpdateBlock'],
      ['SALT', 'lastSaltUpdateBlock'],
    ];
    const blocks: bigint[] = [];
    for (const [track, functionName] of tracks) {
      let block: bigint;
      try {
        block = (await this.publicClient.readContract({
          address: pricingOracle,
          abi: computePricingOracleAbi,
          functionName,
        })) as bigint;
      } catch (cause) {
        throw unavailable(`cannot read ${functionName}()`, cause);
      }
      if (typeof block !== 'bigint' || block === 0n) {
        throw unavailable(`the ${track} price was never set by a committee round`);
      }
      if (!blocks.includes(block)) blocks.push(block);
    }
    const now = BigInt(Math.floor(Date.now() / 1000));
    const bound = this.oracleStalenessSeconds;
    for (const blockNumber of blocks) {
      let updatedAt: unknown;
      try {
        updatedAt = (await this.publicClient.getBlock({ blockNumber }))?.timestamp;
      } catch (cause) {
        throw unavailable(`cannot read block ${blockNumber}`, cause);
      }
      if (typeof updatedAt !== 'bigint') {
        throw unavailable(`block ${blockNumber} has no timestamp`);
      }
      if (updatedAt > now + bound) {
        throw unavailable(`update time ${updatedAt} is more than ${bound}s ahead of this clock`);
      }
      const age = now > updatedAt ? now - updatedAt : 0n;
      if (age > bound) {
        throw unavailable(`last update ${age}s ago exceeds the ${bound}s bound`);
      }
    }
  }

  /**
   * Read an institution's credit balance from BulkComputeGateway
   * (CM-06 WP-06.3). Returns the raw PFLOP-hour count (18 decimals).
   *
   * Returns `0n` when `bulkComputeGateway` is the zero address — the
   * webapp uses this to render an "address not configured" hint
   * without throwing. Throws `NotOnThisNetworkError` when the address map
   * has no gateway at all (the contract is not on this network), so a
   * missing contract is never shown as a zero balance.
   */
  async getCreditBalance(institution: Address): Promise<bigint> {
    const bulkComputeGateway = this.need('bulkComputeGateway');
    if (bulkComputeGateway === '0x0000000000000000000000000000000000000000') {
      return 0n;
    }
    if (!isAddress(institution)) {
      throw new MarketplaceError(
        `invalid institution: ${institution}`,
        'invalid_address',
      );
    }
    await this.verifyNetwork();
    try {
      return (await this.publicClient.readContract({
        address: bulkComputeGateway,
        abi: bulkComputeGatewayAbi,
        functionName: 'getCreditBalance',
        args: [institution],
      })) as bigint;
    } catch (cause) {
      throw new MarketplaceError(
        `getCreditBalance failed: ${(cause as Error).message ?? cause}`,
        'chain_unavailable',
        cause,
      );
    }
  }

  /**
   * Fetch CreditsPurchased + CreditsSpent logs for an institution
   * between two blocks. Used by the /credits history table. The
   * caller parses the raw logs through parseCreditsEvents() — we
   * return Log[] here (not typed events) so the UI can merge the
   * results with a polling loop that tracks seen txHashes without
   * re-decoding.
   *
   * Returns an empty array when bulkComputeGateway is the zero
   * sentinel — no pre-deployment RPC thrash.
   */
  async fetchCreditsLogs(
    institution: Address,
    fromBlock: bigint | 'earliest',
    toBlock: bigint | 'latest',
  ): Promise<Log[]> {
    const gateway = this.need('bulkComputeGateway');
    if (gateway === '0x0000000000000000000000000000000000000000') {
      return [];
    }
    await this.verifyNetwork();
    // Two separate getLogs calls because the event signatures differ
    // — viem doesn't batch filters for distinct event ABIs. We merge
    // client-side. Errors on either fan out through a Promise.all
    // so one failing filter fails the whole fetch (callers retry).
    const [purchasedLogs, spentLogs] = await Promise.all([
      this.publicClient.getLogs({
        address: gateway,
        event: purchasedEvent,
        args: { institution },
        fromBlock,
        toBlock,
      }),
      this.publicClient.getLogs({
        address: gateway,
        event: spentEvent,
        args: { institution },
        fromBlock,
        toBlock,
      }),
    ]);
    return [...purchasedLogs, ...spentLogs] as Log[];
  }

  /**
   * Read ERC20.allowance(owner, spender) for the credits buy flow.
   * The webapp uses this to skip the approve step when the existing
   * allowance already covers the requested amount. Returns 0n on
   * any read failure (conservative — callers then prompt approve).
   */
  async erc20Allowance(
    token: Address,
    owner: Address,
    spender: Address,
  ): Promise<bigint> {
    try {
      return (await this.publicClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [owner, spender],
      })) as bigint;
    } catch {
      return 0n;
    }
  }

  /**
   * Read ERC20.balanceOf(account) for the connected buyer. Used by
   * the buy-credits form to render "insufficient USDC" ahead of the
   * on-chain revert. Returns 0n on failure.
   */
  async erc20BalanceOf(token: Address, account: Address): Promise<bigint> {
    try {
      return (await this.publicClient.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [account],
      })) as bigint;
    } catch {
      return 0n;
    }
  }

  /**
   * Read the MIN_PURCHASE_USD constant from BulkComputeGateway so
   * the buy form can validate input before a revert. Falls back to
   * the Solidity default (10_000_000 = $10.00 at 6 decimals) when
   * the address is zero or the read fails.
   */
  async minPurchaseUsd(): Promise<bigint> {
    const bulkComputeGateway = this.need('bulkComputeGateway');
    if (bulkComputeGateway === '0x0000000000000000000000000000000000000000') {
      return 10_000_000n;
    }
    await this.verifyNetwork();
    try {
      return (await this.publicClient.readContract({
        address: bulkComputeGateway,
        abi: bulkComputeGatewayAbi,
        functionName: 'MIN_PURCHASE_USD',
      })) as bigint;
    } catch {
      return 10_000_000n;
    }
  }

  /**
   * Fetch a provider's full profile (stake + reputation + job counts).
   * Returns `null` if the provider isn't registered.
   */
  async getProviderProfile(address: Address): Promise<ProviderProfile | null> {
    if (!isAddress(address)) {
      throw new MarketplaceError(
        `invalid address: ${address}`,
        'invalid_address',
      );
    }
    const computeMarketplace = this.need('computeMarketplace');
    await this.verifyNetwork();
    try {
      const tuple = (await this.publicClient.readContract({
        address: computeMarketplace,
        abi: computeMarketplaceAbi,
        functionName: 'getProvider',
        args: [address],
      })) as {
        isRegistered: boolean;
        stake: bigint;
        totalJobsCompleted: bigint;
        totalJobsFailed: bigint;
        reputationScore: bigint;
        currentActiveJobs: bigint;
        maxConcurrentJobs: bigint;
      };
      if (!tuple.isRegistered) return null;
      return { address, ...tuple };
    } catch (cause) {
      throw new MarketplaceError(
        `getProvider failed: ${(cause as Error).message ?? cause}`,
        'chain_unavailable',
        cause,
      );
    }
  }
}
