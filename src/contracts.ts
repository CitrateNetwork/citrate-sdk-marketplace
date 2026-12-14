// Deployed contract addresses on Citrate testnet (chain id 40204).
//
// Reads from a vendored copy of the federation-canonical contract-address
// table at `src/generated/addresses.json` (source of truth: the live network,
// `citrate-chain/contracts/addresses/40204.json`, the root book) and the genesis block
// hash of that network at `src/generated/network.json` (confirmed by citrate-chain
// `core/consensus/src/tok1b_cut.rs` for the TOK1B book). After a chain re-roll, run `npm run sync-addresses` from
// this repo root and commit the diff — no inline edit, no chance of drift
// versus the gateway / node-agent / explorer.
import type { Address } from 'viem';

import canonicalAddresses from './generated/addresses.json';
import canonicalNetwork from './generated/network.json';

/// Block-0 hash of the network the vendored book describes (TOK1B, the live network since
/// 2026-12-11). Every network on chain id 40204 shares that id, so MarketplaceClient compares
/// block 0 with this before it reads the book's contracts.
export const EXPECTED_GENESIS_HASH: string = canonicalNetwork.genesisHash.toLowerCase();

/// Citrate testnet (chain id 40204).
export const CITRATE_TESTNET_CHAIN_ID = 40204 as const;

/// Book name of each address the client uses.
export const BOOK_NAMES = {
  modelRegistry: 'ModelRegistry',
  pricingOracle: 'ComputePricingOracle',
  inferenceRouter: 'InferenceRouter',
  computeMarketplace: 'ComputeMarketplace',
  bulkComputeGateway: 'BulkComputeGateway',
  computePoolTraining: 'ComputePoolTraining',
} as const;

export type MarketplaceAddressKey = keyof typeof BOOK_NAMES;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BOOK_CONTRACTS = canonicalAddresses.contracts as Record<string, string | undefined>;

/// The book's address for `name`, or `null` when the book has no such contract. Absent stays
/// absent: no address of an earlier network and no zero address stands in for it.
function fromBook(name: string): Address | null {
  const addr = Object.prototype.hasOwnProperty.call(BOOK_CONTRACTS, name) ? BOOK_CONTRACTS[name] : undefined;
  return typeof addr === 'string' && ADDRESS_RE.test(addr) ? (addr as Address) : null;
}

/// Per-environment address resolver. Webapp callers should pass in
/// their own override map for non-testnet networks. `null` means the
/// contract is not on that network: a client method that needs it throws
/// `NotOnThisNetworkError`.
export interface MarketplaceAddresses {
  modelRegistry: Address | null;
  pricingOracle: Address | null;
  inferenceRouter: Address | null;
  computeMarketplace: Address | null;
  bulkComputeGateway: Address | null;
  computePoolTraining: Address | null;
}

/// Canonical addresses for the testnet deployment (chain 40204), built
/// once from the vendored canonical at module load. On TOK1B the book has
/// ModelRegistry and InferenceRouter; the other four are `null`.
export const TESTNET_ADDRESSES: Readonly<MarketplaceAddresses> = Object.freeze({
  modelRegistry: fromBook(BOOK_NAMES.modelRegistry),
  pricingOracle: fromBook(BOOK_NAMES.pricingOracle),
  inferenceRouter: fromBook(BOOK_NAMES.inferenceRouter),
  computeMarketplace: fromBook(BOOK_NAMES.computeMarketplace),
  bulkComputeGateway: fromBook(BOOK_NAMES.bulkComputeGateway),
  computePoolTraining: fromBook(BOOK_NAMES.computePoolTraining),
});

/// The address keys the vendored book has no contract for.
export const ABSENT_ON_THIS_NETWORK: readonly MarketplaceAddressKey[] = Object.freeze(
  (Object.keys(BOOK_NAMES) as MarketplaceAddressKey[]).filter((k) => TESTNET_ADDRESSES[k] === null),
);

/// Convenience: testnet defaults.
export function defaultAddresses(): MarketplaceAddresses {
  return { ...TESTNET_ADDRESSES };
}
