---
created: 2026-12-26T23:02:00Z
branch: feat/tok1b-sdk-20261226
author: Citrate SDK contributors
status: draft
---

<div align="center">

# @citratelabs/marketplace-sdk

**TypeScript bindings and network-aware provider discovery for Citrate.**

Typed contract ABIs · calldata builders · an [x402](https://docs.citrate.ai) payment client · a read-only browsing client — all built on [viem](https://viem.sh) for the **Citrate Network** (EVM chain **40204**).

[![npm version](https://img.shields.io/npm/v/@citratelabs/marketplace-sdk.svg?logo=npm)](https://www.npmjs.com/package/@citratelabs/marketplace-sdk)
[![npm downloads](https://img.shields.io/npm/dm/@citratelabs/marketplace-sdk.svg)](https://www.npmjs.com/package/@citratelabs/marketplace-sdk)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![types](https://img.shields.io/badge/types-included-blue.svg)](#api-reference)
[![chain](https://img.shields.io/badge/chain-40204-6f42c1.svg)](https://explorer.citrate.ai)
[![built with viem](https://img.shields.io/badge/built%20with-viem-1a1a1a.svg)](https://viem.sh)

[Website](https://citrate.ai) · [Docs](https://docs.citrate.ai) · [Explorer](https://explorer.citrate.ai) · [Run a node](https://citrate.ai/download) · [npm](https://www.npmjs.com/package/@citratelabs/marketplace-sdk) · [Contribute → free membership](https://github.com/CitrateNetwork/.github/blob/main/CONTRIBUTING.md)

</div>

---

**TOK1B preview · 0.3.0-rc.1**. The published 0.2.1 package targets the retired r1007 network. Both networks use chain ID 40204. Use the candidate's genesis check before reading contracts.

> **Network status (TOK1B, chain 40204, since 2026-12-11).** The live address book includes `ModelRegistry` and `InferenceRouter`. The default client supports provider discovery through `listProviders`. Pricing, job posting, compute credits and training require `ComputePricingOracle`, `ComputeMarketplace`, `BulkComputeGateway` and `ComputePoolTraining`, which are absent on TOK1B.
>
> With the default book, `estimateCost`, `getProviderProfile`, `getCreditBalance`, `fetchCreditsLogs` and `minPurchaseUsd` throw `NotOnThisNetworkError` before any RPC call. To use those methods on a compatible deployment, supply its `addresses` and `expectedGenesisHash`. The availability of calldata builders and x402 helpers does not establish service availability on a particular network.

## Quick facts

| | |
|---|---|
| **Package** | `@citratelabs/marketplace-sdk` (public npm) |
| **What it does** | List providers on TOK1B. Build calldata for job posting and credit purchases on compatible deployments. Sign x402 payments for supported services. |
| **Chain** | Citrate Network — EVM-compatible, GhostDAG, chain ID **40204**, RPC `https://rpc.citrate.ai` |
| **Language / target** | TypeScript, ESM, Node.js ≥ 20 and modern browsers |
| **Runtime dependency** | [`viem`](https://viem.sh) `^2.56` (peer to your app's client) |
| **License** | Apache-2.0 · Licensor: Citrate Inc. |
| **Repository** | [github.com/CitrateNetwork/citrate-sdk-marketplace](https://github.com/CitrateNetwork/citrate-sdk-marketplace) |
| **Docs** | [docs.citrate.ai](https://docs.citrate.ai) |

## Table of contents
- [What is @citratelabs/marketplace-sdk?](#what-is-citratelabsmarketplace-sdk)
- [Features](#features)
- [Install](#install)
- [Quickstart](#quickstart)
- [API reference](#api-reference)
- [Concepts](#concepts)
- [Connect it to a local chain](#connect-it-to-a-local-chain)
- [Configuration](#configuration)
- [FAQ](#faq)
- [Ecosystem](#ecosystem)
- [Contributing, security & license](#contributing-security--license)

## What is @citratelabs/marketplace-sdk?

Use `MarketplaceClient` to read provider listings. For other deployments, pass an explicit address map and expected genesis. Choose a wallet and payment flow supported on that deployment.

**Contract availability.** The four absent contracts in the [network status](#citratelabsmarketplace-sdk) have `null` entries in `TESTNET_ADDRESSES`. Use `ABSENT_ON_THIS_NETWORK` to check availability and handle the `not_on_this_network` error code. The SDK never falls back to an address from an earlier network. Calldata builders and event parsers use the addresses you supply.

**Network guard.** Several networks share chain id 40204 (r1005, r1006, r1007 and TOK1B do), so with the default address book `MarketplaceClient` reads block 0 before its first contract read and throws `MarketplaceError` with code `wrong_network` unless the hash is `EXPECTED_GENESIS_HASH`. Call `market.verifyNetwork()` to check up front. When you pass your own `addresses` no check runs unless you also pass `expectedGenesisHash`; `expectedGenesisHash: null` turns it off.

## Features

The package includes viem ABIs, offline calldata builders and parsers, a read client and x402 helpers. Check `ABSENT_ON_THIS_NETWORK` before offering a contract-specific feature.

## Install

This branch builds a prerelease. From the repository root, run the commands below. Install the resulting tarball in your application with viem.

```sh
npm ci --ignore-scripts
bash scripts/pack-release.sh
```

The script rebuilds `dist` with the publish configuration, checks the archive for source maps and missing entry points, and prints the tarball name. A directory pack can run the development `prepare` script again. Use the checked tarball for release review.

The publish workflow defaults to `rc` for release candidates, `next` for other prereleases and `latest` for stable versions. It rejects `latest` on any prerelease.

Use ESM `import` on Node 20 or newer. CommonJS callers can load the package with `await import('@citratelabs/marketplace-sdk')`.

## Quickstart

Supply a real 32-byte model hash from the registry. This example only reads state.

```ts
import { createPublicClient, http, type Hex } from 'viem';
import { MarketplaceClient, CITRATE_TESTNET_CHAIN_ID } from '@citratelabs/marketplace-sdk';

export async function providers(modelHash: Hex) {
  const publicClient = createPublicClient({ transport: http('https://rpc.citrate.ai') });
  if (await publicClient.getChainId() !== CITRATE_TESTNET_CHAIN_ID) throw new Error('Wrong chain');
  const market = new MarketplaceClient({ publicClient });
  await market.verifyNetwork();
  return market.listProviders(modelHash);
}
```

## API reference

All exports are typed and tree-shakeable. Import only what you use.

### Client
| Export | Purpose |
|---|---|
| `MarketplaceClient` | viem-based, read-only-by-default client — `listProviders(modelHash)`, `estimateCost(...)` |
| `MarketplaceClientOptions` | `{ publicClient, addresses?, expectedGenesisHash? }` |

### Calldata builders & event parsers
| Group | Exports |
|---|---|
| **Jobs** | `postJobCalldata`, `parseJobEvents`, `TIER`, types `PostJobArgs`, `JobEvent` |
| **Training** | `requestTrainingJobCalldata`, `joinTrainingJobCalldata`, `closeRecruitmentCalldata`, `commitEpochCalldata`, `challengeStepCalldata`, `voteChallengeCalldata`, `reassignCoordinatorCalldata`, `finalizeTrainingJobCalldata`, `parseTrainingEvents`, types `TrainingJobSpec`, `TrainingEvent` |
| **Credits** | `purchaseComputeCreditsCalldata`, `erc20ApproveCalldata`, `parseCreditsEvents`, types `PurchaseComputeCreditsArgs`, `Erc20ApproveArgs`, `CreditsEvent` |

### x402 payment client
`X402Client`, `signChallenge`, `encodePaymentHeader`, `decodePaymentHeader`, `paymentToBytes`, `bytesToPayment`, `eip712Digest`, `transferWithAuthorizationStructHash`, `wsaltDomainSeparator`, `isTxSigner`, `PAYLOAD_BYTES` · types `PaymentChallenge`, `PaymentPayload`, `Signer`, `TxSigner`, `X402ClientOptions`.

### Wallet
`createWallet`, `unlockWallet`, `encryptKeystore`, `decryptKeystore`, `peekKeystoreAddress`, `hasStoredKeystore`, `clearKeystore`, `CitrateWallet`, `InjectedSigner`, `hasInjectedProvider`, `WalletKind` · types `Keystore`, `CitrateWalletState`, `EthereumProvider`, `InjectedSignerOptions`, `WalletKindValue`.

### ABIs
`inferenceRouterAbi`, `computeMarketplaceAbi`, `computePricingOracleAbi`, `bulkComputeGatewayAbi`, `computePoolTrainingAbi`, `erc20Abi`.

### Addresses, formatting & types
`CITRATE_TESTNET_CHAIN_ID` (`40204`), `EXPECTED_GENESIS_HASH`, `TESTNET_ADDRESSES`, `ABSENT_ON_THIS_NETWORK`, `BOOK_NAMES`, `defaultAddresses()`, types `MarketplaceAddresses`, `MarketplaceAddressKey` · `grainsToSalt`, `grainsToSaltDisplay` (SALT base-unit "grains" → display) · `PaymentMethod`, `VerificationTier`, `MarketplaceError`, `NotOnThisNetworkError`, types `ProviderInfo`, `ProviderProfile`, and re-exported `Address`, `Hex` from viem.

## Concepts

- **Compute marketplace** — buyers post inference/training jobs; providers are matched, priced by `ComputePricingOracle`, routed by `InferenceRouter`, and settled on `ComputeMarketplace`. Learn more at [docs.citrate.ai](https://docs.citrate.ai).
- **x402 payments** — Citrate's HTTP-402 pay-per-request scheme. The buyer signs an EIP-712 `transferWithAuthorization` over Wrapped SALT; the gateway verifies and settles. This SDK produces the exact bytes the Rust gateway expects.
- **Verification tiers** — providers carry a `VerificationTier`; use it to filter for attested/TEE compute.
- **SALT & grains** — the native token is SALT; `grains` is its integer base unit. `grainsToSalt` / `grainsToSaltDisplay` convert for display. Tokenomics are not yet determined; see [docs.citrate.ai](https://docs.citrate.ai).
- **Chain 40204** — the Citrate Network testnet. Browse it on the [explorer](https://explorer.citrate.ai); run your own node from [citrate.ai/download](https://citrate.ai/download).

## Connect it to a local chain

Point the SDK at a local devnet instead of the public testnet:

1. Run a Citrate node (chain 40204) from [citrate-chain](https://github.com/CitrateNetwork/citrate-chain) and deploy the marketplace contracts — it serves JSON-RPC on `http://localhost:8545`.
2. Point viem at it and pass your locally-deployed addresses:
   ```ts
   const local = defineChain({
     id: CITRATE_TESTNET_CHAIN_ID,
     name: 'Citrate Local',
     nativeCurrency: { name: 'Citrate', symbol: 'CIT', decimals: 18 },
     rpcUrls: { default: { http: ['http://localhost:8545'] } },
   });
   const publicClient = createPublicClient({ chain: local, transport: http('http://localhost:8545') });
   const market = new MarketplaceClient({
     publicClient,
     addresses: { /* your deployed contract addresses */ },
   });
   ```
   Read the local addresses from the chain repo's generated `contracts/addresses/40204.json`.
3. `await publicClient.getChainId()` returns `40204`; then `market.listProviders(...)` / `estimateCost(...)` resolve against your local contracts.

## Configuration

No environment variables — configuration is code-level:

| Setting | Default | Purpose |
|---|---|---|
| `MarketplaceClient({ publicClient })` | — | a viem `PublicClient` bound to your target chain/RPC |
| `MarketplaceClient({ addresses })` | `TESTNET_ADDRESSES` (chain 40204, TOK1B book; `null` for a contract that is not on it) | override deployed contract addresses |
| `MarketplaceClient({ expectedGenesisHash })` | `EXPECTED_GENESIS_HASH` with the default book; none with your own `addresses` | block-0 hash the RPC must report; `null` turns the check off |
| `CITRATE_TESTNET_CHAIN_ID` | `40204` | exported constant for chain setup |

Vendored addresses refresh with `npm run sync-addresses` (sources of truth: the root book `citrate-chain/contracts/addresses/40204.json` and its `genesisHash`, confirmed for the TOK1B book by `GENESIS` in `core/consensus/src/tok1b_cut.rs`, and for a book of the earlier shape by the matching `R<n>_GENESIS` constant in `core/consensus/src/hardening.rs`; `CITRATE_CHAIN_DIR` points at another checkout); `npm run sync-addresses:check` fails on drift.

## FAQ

**What is Citrate?** An EVM-compatible GhostDAG layer-1 (chain ID 40204) whose core use case is a decentralized marketplace for AI inference and federated GPU training. See [citrate.ai](https://citrate.ai).

**Which chain / network does this SDK target?** The Citrate Network, chain ID **40204**, public RPC `https://rpc.citrate.ai`. Pass your own RPC/addresses for local or private deployments.

**Do I need an API key or private registry?** No. It's a public Apache-2.0 package on npm. You only need `viem`.

**Do I need a wallet to read the marketplace?** No — `MarketplaceClient` is read-only by default. Signing (posting jobs, buying credits, x402 payments) needs a signer/wallet, provided by the SDK's wallet module or your own viem `WalletClient`.

**How do I get the current contract addresses?** They're vendored for chain 40204 (`TESTNET_ADDRESSES` / `defaultAddresses()`), sourced from the root book `citrate-chain/contracts/addresses/40204.json` (TOK1B today). A contract that is not on TOK1B is `null` there, and the client method that needs it throws `NotOnThisNetworkError`. Override via `MarketplaceClient({ addresses })`.

**How does this differ from `@citratelabs/sdk` (citrate-sdk-js)?** [citrate-sdk-js](https://github.com/CitrateNetwork/citrate-sdk-js) is the general-purpose SDK + inference-gateway client; `marketplace-sdk` is focused on the on-chain compute marketplace contracts and x402 settlement.

**Can this SDK deploy or verify contracts?** No. It binds the marketplace contracts that are already deployed (in r1006 block 0) and builds calldata for them. To deploy your own contract and verify its source on [CitrateScan](https://explorer.citrate.ai), use `deployAndVerify` / `verifyContract` from [`@citratelabs/sdk`](https://www.npmjs.com/package/@citratelabs/sdk) >= 0.4.0, or `deploy_and_verify` / `verify_contract` from [`citrate-labs-sdk`](https://pypi.org/project/citrate-labs-sdk/) >= 0.8.0 on PyPI. CitrateScan's verification API is Etherscan-compatible at `https://explorer.citrate.ai/api`.

**What is x402?** An HTTP-402 "pay-per-request" payment scheme; this SDK signs the EIP-712 authorization the Citrate gateway verifies. See [docs.citrate.ai](https://docs.citrate.ai).

## Ecosystem

- 🌐 **Website** — [citrate.ai](https://citrate.ai)
- 📚 **Docs** — [docs.citrate.ai](https://docs.citrate.ai)
- 🔎 **Explorer** — [explorer.citrate.ai](https://explorer.citrate.ai)
- ⬇️ **Run a node** — [citrate.ai/download](https://citrate.ai/download)
- ⛓️ **Chain & contracts** — [citrate-chain](https://github.com/CitrateNetwork/citrate-chain)
- 🧰 **General SDK, gateway client, contract deploy + verify** — [`@citratelabs/sdk`](https://www.npmjs.com/package/@citratelabs/sdk) ([citrate-sdk-js](https://github.com/CitrateNetwork/citrate-sdk-js)) · Python: [`citrate-labs-sdk`](https://pypi.org/project/citrate-labs-sdk/) ([citrate-sdk-python](https://github.com/CitrateNetwork/citrate-sdk-python))
- 🧩 **Built on** — [viem](https://viem.sh)

## Contributing, security & license

- **Contributing** — see [`CONTRIBUTING.md`](CONTRIBUTING.md) (DCO sign-off). Contributors are eligible for free Citrate membership.
- **Security** — see [`SECURITY.md`](SECURITY.md); please report vulnerabilities privately.
- **License** — [Apache-2.0](LICENSE). This is the open-source infrastructure tier of Citrate's open-core model; the commercial application layer is source-available under BUSL-1.1. Licensor: **Citrate Inc.**
