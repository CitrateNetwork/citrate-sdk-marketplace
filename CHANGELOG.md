---
created: 2026-12-26T23:02:00Z
branch: feat/tok1b-sdk-20261226
author: Citrate SDK contributors
status: draft
---

# Changelog

All notable changes to `@citratelabs/marketplace-sdk` are documented here. This project follows
[Semantic Versioning](https://semver.org/); while it is 0.x, a minor release may carry breaking
changes.

## [Unreleased] · 0.3.0-rc.1

The package declares ESM. Use `import` or dynamic `import()`. The address generator now produces a typed runtime module from the canonical book. Native Node no longer needs a JSON loader. Use `npm run sync-addresses:check` to check both artifacts.

### Changed

- The release workflow chooses a channel from the package version. Prereleases
  cannot use `latest`. CI and release use `bash scripts/pack-release.sh` to
  produce a clean archive and reject source maps or missing entry points.

- Breaking (0.x): the vendored address book and the genesis check move to the TOK1B network (live
  since 2026-12-11, chain id still 40204). `EXPECTED_GENESIS_HASH` is
  `0xe369690404ecbcaeeeca7e9706ee0398e25c8d35e49c9752ff3fa94fdcdff82e`.
- `npm run sync-addresses` reads the `bookKind: "tok1b"` root book: no `aaStack` section, genesis
  confirmed by `GENESIS` and `CHAIN_ID` in citrate-chain `core/consensus/src/tok1b_cut.rs`.
  `network.json` gains `bookKind`. A placeholder tok1b book, an unknown `bookKind` and a tok1b
  book with an `aaStack` section are refused. A book of the earlier shape still syncs by the
  `R<n>_GENESIS` rule. The CI drift gate checks out `tok1b_cut.rs` as well.
- `MarketplaceAddresses` entries are `Address | null`. The TOK1B book has `ModelRegistry` and
  `InferenceRouter`; `pricingOracle`, `computeMarketplace`, `bulkComputeGateway` and
  `computePoolTraining` are `null` in `TESTNET_ADDRESSES` (see `ABSENT_ON_THIS_NETWORK`).
- New `NotOnThisNetworkError` (extends `MarketplaceError`, code `not_on_this_network`). With the
  default book, `estimateCost`, `getProviderProfile`, `getCreditBalance`, `fetchCreditsLogs` and
  `minPurchaseUsd` throw it before any RPC call. `getCreditBalance`, `fetchCreditsLogs` and
  `minPurchaseUsd` keep their documented answer for an explicit zero address; a missing contract
  is an error, not `0n`, `[]` or the default minimum.
- `MarketplaceClient.estimateCost` fails closed on a stale or unset oracle price (X21, oracle v2
  ADR fed#745 consumer C9). Before the price is read it checks that both v1 price tracks
  (`lastComputeUpdateBlock()`, `lastSaltUpdateBlock()`) were set by a committee round and that
  each track's block is at most `oracleStalenessSeconds` old (default
  `DEFAULT_ORACLE_STALENESS_SECONDS` = 900, a time bound, not a block count). Otherwise it throws
  `MarketplaceError` with code `price_unavailable` and reads no price. A 0 or non-integer
  `oracleStalenessSeconds` is refused at construction.

## [0.2.1] - 2026-11-09 — trusted publishing; 0.2.0 never reached npm

No API or address change from 0.2.0. 0.2.0 was tagged on 2026-10-30, but its publish run failed
(npmjs answered E404 on the PUT: the stored `NPM_TOKEN` no longer had publish rights), so npm
still serves 0.1.1 with the r1005 book. r1006 is now the network rpc.citrate.ai serves (block 0
`0xa3651a27…6cdd4`), so 0.2.1 is the release that ships the r1006 book and the network guard.

### Changed

- `.github/workflows/publish.yml` publishes through npm trusted publishing (OIDC), the same path
  as `@citratelabs/sdk` in citrate-sdk-js `release.yml` (PBA-L6-004). No npm token is read; the
  job mints a per-run credential with `id-token: write`, upgrades npm to 11.6.2 (trusted
  publishing needs >= 11.5.1), runs on Node 22, and passes `--provenance`. `setup-node` no longer
  takes `registry-url`, so no `_authToken` placeholder is written. A re-run on a version already on
  the registry skips the publish. The tests-before-publish order, the tag/version match and the
  dist-tag allowlist (SMK-B-001) are unchanged.

### Tests

- `test/publish-workflow.test.ts`: 7 new tests pin the trusted-publishing path (no `NPM_TOKEN`
  or `NODE_AUTH_TOKEN`, no `registry-url`, `id-token: write`, npm >= 11.5.1 before publish,
  `--provenance`, skip-if-published, the version and dist-tag gates). 189 -> 196.

### Docs

- README: contract deployment and CitrateScan verification live in `@citratelabs/sdk` >= 0.4.0
  (`deployAndVerify`, `verifyContract`) and `citrate-labs-sdk` >= 0.8.0 on PyPI
  (`deploy_and_verify`, `verify_contract`). This package does not deploy contracts: the
  marketplace contracts it binds are in r1006 block 0.

## [0.2.0] - 2026-10-27 — r1006 address book and a genesis guard

Held for the r1006 public cutover: publish only after rpc.citrate.ai serves r1006.

### Changed

- Address book follows the r1006 network of 40204 (genesis block
  `0xa3651a272fe411948cbb4cf7cca4cee44be4248d32ab4376cea7636821c6cdd4`).
  `src/generated/addresses.json` is re-synced with `npm run sync-addresses` from citrate-chain
  `contracts/addresses/r1006/40204.json` (final since a857443e; every contract is in block 0); no
  hand edits. The six marketplace contracts move to their r1006 addresses
  (`ComputeMarketplace 0x2fec2ac1…`, `InferenceRouter 0x165b811c…`, `ComputePricingOracle
  0xc3b66ef2…`, `BulkComputeGateway 0x37a9dec7…`, `ComputePoolTraining 0x736034d7…`,
  `ModelRegistry 0x4c367f77…`). Contracts not in r1006 block 0 (`LiquidStakingPool`,
  `CitAgentTimelock`, the DPF and tenant/governance-kit registries) are no longer in the
  vendored book.
- `scripts/sync-addresses.mjs` reads the r1006 book and also writes
  `src/generated/network.json` with the genesis hash parsed from `R1006_GENESIS` in citrate-chain
  `core/consensus/src/hardening.rs`; `--check` covers both files. `CITRATE_CHAIN_DIR` points it
  at another checkout. The CI `address-drift` job sparse-checks-out those two files.

### Added

- Network guard. r1005 and r1006 share chain id 40204, so the chain id cannot tell them apart.
  With the default address book, `MarketplaceClient` reads block 0 before its first contract
  read (`listProviders`, `estimateCost`, `getCreditBalance`, `fetchCreditsLogs`,
  `minPurchaseUsd`, `getProviderProfile`) and throws `MarketplaceError` code `wrong_network`
  unless the hash is `EXPECTED_GENESIS_HASH`. `market.verifyNetwork()` runs the check up front.
  `expectedGenesisHash` overrides the hash (and turns the check on for caller-supplied
  `addresses`); `null` turns it off.
- `EXPECTED_GENESIS_HASH` export.

### Tests

- `test/r1006-network.test.ts` (15 tests): the r1006 book, no r1005 address, and the guard on
  every book read (wrong genesis, missing or unreadable block 0, failure not cached, opt-out,
  override).
- The `client.test.ts` mock `PublicClient` answers block 0 with the vendored genesis.

### Docs

- README: the r1006 book, the network guard, and "Tokenomics are not yet determined; see
  docs.citrate.ai."
