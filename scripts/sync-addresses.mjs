#!/usr/bin/env node
/**
 * Sync the canonical Citrate contract-address table from citrate-chain into
 * this repo's committed vendored copy at `src/generated/addresses.json`, and
 * the genesis block hash of the network that book describes into
 * `src/generated/network.json`. Emit the runtime subset as `src/generated/book.ts`
 * so ESM clients need neither JSON import attributes nor a bundler.
 *
 * Sources of truth (citrate-chain, the sibling checkout or CITRATE_CHAIN_DIR):
 *   contracts/addresses/<chain id>.json    the ROOT book: the live network, block-0 and
 *                                          post-genesis contracts (scripts/addresses/
 *                                          emit_root_book.py; npm @citratelabs/chain-config).
 *                                          Its genesisHash is the network's block-0 hash.
 *   core/consensus/src/hardening.rs        the R<n>_GENESIS constants: exactly one must equal
 *                                          the book's genesisHash. No release is named here,
 *                                          so a new genesis turns --check red by itself.
 *   core/consensus/src/tok1b_cut.rs        a `bookKind: "tok1b"` root book only: its GENESIS
 *                                          byte array and CHAIN_ID must equal the book's
 *                                          genesisHash and chainId (the TOK1B network has no
 *                                          R<n>_GENESIS constant and no `aaStack` section).
 *
 * Run via `pnpm sync-addresses`. Diffs the result against the committed copy
 * and exits non-zero if anything mismatches when invoked with `--check` (CI
 * gate). Without `--check`, overwrites and prints what changed.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
// citrate-chain is a sibling of this repo under citrate-labs/ (or CITRATE_CHAIN_DIR).
const CHAIN_DIR = process.env.CITRATE_CHAIN_DIR
  ? resolve(process.env.CITRATE_CHAIN_DIR)
  : resolve(REPO_ROOT, "..", "citrate-chain");
// The chain id is the vendored book's own (src/generated/addresses.json), so a sync can never
// silently switch chains: a book for another chain id is refused below.
const CHAIN_ID = JSON.parse(readFileSync(resolve(REPO_ROOT, "src", "generated", "addresses.json"), "utf8")).chainId;
const BOOK_RELPATH = `contracts/addresses/${CHAIN_ID}.json`;
const GENESIS_RELPATH = "core/consensus/src/hardening.rs";
const TOK1B_CUT_RELPATH = "core/consensus/src/tok1b_cut.rs";
const CANONICAL = resolve(CHAIN_DIR, BOOK_RELPATH);
const GENESIS_RS = resolve(CHAIN_DIR, GENESIS_RELPATH);
const TOK1B_CUT_RS = resolve(CHAIN_DIR, TOK1B_CUT_RELPATH);
const VENDORED = resolve(REPO_ROOT, "src", "generated", "addresses.json");
const VENDORED_NETWORK = resolve(REPO_ROOT, "src", "generated", "network.json");
const RUNTIME_BOOK = resolve(REPO_ROOT, "src", "generated", "book.ts");

const CHECK_MODE = process.argv.includes("--check");

for (const p of [CANONICAL, GENESIS_RS]) {
  if (!existsSync(p)) {
    console.error(
      `[sync-addresses] canonical input not found at ${p}\n` +
        "  Make sure citrate-chain is a sibling of this repo under citrate-labs/ (or set CITRATE_CHAIN_DIR).",
    );
    process.exit(1);
  }
}

const canonical = JSON.parse(readFileSync(CANONICAL, "utf8"));

const fail = (msg) => {
  console.error(`[sync-addresses] ${msg}`);
  process.exit(1);
};

// The book kind decides the shape. No bookKind: a book with its own `aaStack` section
// (r1005 to r1007). "tok1b": every block-0 contract is under `contracts`, there is no `aaStack`
// section, and a contract that is not on the network is absent. Anything else is refused.
if (canonical.bookKind !== undefined && canonical.bookKind !== "tok1b") {
  fail(`unknown bookKind ${JSON.stringify(canonical.bookKind)} in ${BOOK_RELPATH}`);
}
const TOK1B = canonical.bookKind === "tok1b";
if (TOK1B && canonical.placeholder !== false) fail("the tok1b root book is a placeholder (placeholder must be false)");
if (TOK1B && "aaStack" in canonical) fail("a tok1b root book must not carry an aaStack section");

// Minimum-shape gate: a malformed canonical must NOT pollute the vendored
// copy. Reject anything missing `chainId`, `contracts`, or (before tok1b) `aaStack`.
const requiredTop = TOK1B ? ["chainId", "contracts"] : ["chainId", "contracts", "aaStack"];
for (const k of requiredTop) {
  if (!(k in canonical)) {
    console.error(`[sync-addresses] canonical is missing required key: ${k}`);
    process.exit(1);
  }
}
if (canonical.chainId !== CHAIN_ID) {
  console.error(
    `[sync-addresses] canonical chainId is ${canonical.chainId}, expected ${CHAIN_ID}`,
  );
  process.exit(1);
}
if (typeof canonical.genesisHash !== "string" || !/^0x[0-9a-f]{64}$/.test(canonical.genesisHash)) {
  console.error(`[sync-addresses] the root book has no 32-byte lowercase genesisHash (${canonical.genesisHash})`);
  process.exit(1);
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const allAddresses = [
  ...Object.entries(canonical.contracts ?? {}),
  ...Object.entries(canonical.aaStack ?? {}),
  ...Object.entries(canonical.genesis ?? {}),
];
for (const [name, addr] of allAddresses) {
  if (typeof addr !== "string" || !ADDRESS_RE.test(addr)) {
    console.error(
      `[sync-addresses] address for ${name} is not a 20-byte hex: ${addr}`,
    );
    process.exit(1);
  }
}

/** The chain source that confirms the book's genesisHash, as `{ relpath, name }`. */
function confirmGenesis() {
  if (TOK1B) {
    // tok1b: `pub const CHAIN_ID: u64 = <n>;` and `pub const GENESIS: [u8; 32] = [0x.., ...];`.
    if (!existsSync(TOK1B_CUT_RS)) fail(`a tok1b root book needs ${TOK1B_CUT_RELPATH} to confirm its genesis; not found at ${TOK1B_CUT_RS}`);
    const src = readFileSync(TOK1B_CUT_RS, "utf8");
    const ids = [...src.matchAll(/^pub const CHAIN_ID\s*:\s*u64\s*=\s*(\d+)\s*;/gm)];
    const gens = [...src.matchAll(/^pub const GENESIS\s*:\s*\[u8;\s*32\]\s*=\s*\[([^\]]*)\]\s*;/gm)];
    if (ids.length !== 1 || gens.length !== 1) fail(`${TOK1B_CUT_RELPATH} must define CHAIN_ID and GENESIS exactly once`);
    const bytes = gens[0][1].split(",").map((b) => b.trim()).filter(Boolean);
    if (bytes.length !== 32 || !bytes.every((b) => /^0x[0-9a-fA-F]{2}$/.test(b))) fail(`GENESIS in ${TOK1B_CUT_RELPATH} is not 32 bytes`);
    const hash = `0x${bytes.map((b) => b.slice(2).toLowerCase()).join("")}`;
    if (Number(ids[0][1]) !== canonical.chainId) fail(`${TOK1B_CUT_RELPATH} CHAIN_ID ${ids[0][1]} is not the book's chainId ${canonical.chainId}`);
    if (hash !== canonical.genesisHash) fail(`the root book's genesisHash ${canonical.genesisHash} is not the GENESIS constant in ${TOK1B_CUT_RELPATH} (${hash})`);
    return { relpath: TOK1B_CUT_RELPATH, name: "GENESIS" };
  }
  // Before tok1b: the book's genesisHash must equal exactly one R<n>_GENESIS constant.
  const constants = [
    ...readFileSync(GENESIS_RS, "utf8").matchAll(
      /pub const (R\d+_GENESIS)\s*:\s*\[u8;\s*32\]\s*=\s*hex32\(\s*"([0-9a-fA-F]*)"\s*\)/g,
    ),
  ].map((m) => ({ name: m[1], hash: `0x${m[2].toLowerCase()}`, ok: /^[0-9a-fA-F]{64}$/.test(m[2]) }));
  const bad = constants.find((c) => !c.ok);
  if (bad) fail(`${bad.name} in ${GENESIS_RELPATH} is not 32 bytes`);
  const confirming = constants.filter((c) => c.hash === canonical.genesisHash);
  if (confirming.length !== 1) {
    fail(
      `the root book's genesisHash ${canonical.genesisHash} matches ` +
        `${confirming.length === 0 ? "no R<n>_GENESIS constant" : confirming.map((c) => c.name).join(", ")} in ${GENESIS_RELPATH}`,
    );
  }
  return { relpath: GENESIS_RELPATH, name: confirming[0].name };
}
const confirmed = confirmGenesis();
const network = {
  chainId: canonical.chainId,
  genesisHash: canonical.genesisHash,
  ...(TOK1B ? { bookKind: canonical.bookKind } : {}),
  book: `citrate-chain/${BOOK_RELPATH}`,
  genesisSource: `citrate-chain/${confirmed.relpath} ${confirmed.name}`,
};

const serialized = JSON.stringify(canonical, null, 2) + "\n";
const serializedNetwork = JSON.stringify(network, null, 2) + "\n";
const runtimeBook = [
  "// Generated by scripts/sync-addresses.mjs from the canonical root book. Do not edit.",
  `export const genesisHash = ${JSON.stringify(network.genesisHash)};`,
  `export const contracts = ${JSON.stringify(canonical.contracts, null, 2)};`,
  "",
].join("\n");
const outputs = [[VENDORED, serialized], [VENDORED_NETWORK, serializedNetwork], [RUNTIME_BOOK, runtimeBook]];

if (CHECK_MODE) {
  for (const [p, want] of outputs) {
    if (!existsSync(p)) {
      console.error(`[sync-addresses] no vendored copy at ${p}`);
      process.exit(1);
    }
    if (readFileSync(p, "utf8") !== want) {
      console.error(
        `[sync-addresses] ${p} is OUT OF SYNC with canonical. Run \`npm run sync-addresses\` and commit the diff.`,
      );
      process.exit(1);
    }
  }
  console.log("[sync-addresses] vendored copy matches canonical ✓");
  process.exit(0);
}

for (const [p, content] of outputs) writeFileSync(p, content);
console.log(`[sync-addresses] wrote ${outputs.length} files (genesis ${network.genesisHash})`);
console.log(
  `  contracts: ${Object.keys(canonical.contracts ?? {}).length}` +
    `, aaStack: ${Object.keys(canonical.aaStack ?? {}).length}` +
    `, genesis: ${Object.keys(canonical.genesis ?? {}).length}`,
);
