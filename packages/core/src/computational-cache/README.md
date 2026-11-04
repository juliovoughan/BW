# Computational caches

`ComputationalCacheSystem` owns two disposable namespaces. `turn` stores speculative
computations; `world` stores reconstructible derived results. Neither contains
exclusive canonical information. Saves, checkpoints and journal receipts remain in
their existing stores.

Construct a system with a `ComputationalCacheStorage`, a save lineage identity,
optional budgets and a SHA-256 implementation. The Node adapter is in
`tools/storage/cache-node.ts`; core also exports memory and IndexedDB adapters.
Node always appends its dedicated cache directory. IndexedDB uses a separate
database by default. Deleting cache segments never invokes save/journal APIs.

An identity requires `worldId`, `schemaVersion`, `rulesVersion` and
`configurationHash`, with optional `branchId`. Hosts must persist a stable lineage
identifier and create a new branch identifier for independent copies. A seed or a
display name alone is insufficient. Operations additionally include their own
input version, logical time and typed cognitive/physical/derived dependencies.
The CTS verifies exact input proofs before accepting prepared decisions.

Use `get` during cooperative preparation; `peek` only reads detached hot data and
never waits for disk. `put` stages bounded JSON records; `flush` groups records into
bounded, checksummed segments and atomically replaces each segment. A normal
`close` flushes pending records and retains persisted files. Storage failures fall
back to hot values or misses. Recomputing is always permitted.

Maintenance APIs are `getCacheStats`, `getCacheBudget`, `configureCacheBudget`,
`validateCache`, `rebuildCache`, `clearTurnCache`, `clearWorldCache` and
`clearAllComputationalCaches`. Clearing defaults to this identity; the explicit
`allIdentities` option applies across the dedicated cache storage. `clearCache`
reclaims only hot and pending in-memory results for the Memory Budget manager.

Budgets bound encoded hot payloads/keys, encoded pending requests/keys/payloads,
queue admission, entry and segment sizes, and retained bytes for each disk
namespace. These counters are not a measurement of JavaScript heap overhead.
Writes may briefly occupy one bounded staging buffer before disk eviction runs.
Maintenance rejects an overfull operation queue with
`ComputationalCacheBackpressureError`; retry after it drains. Speculative reads
and puts may instead return misses/false under backpressure.

Checksums reject corrupt or partially written records. Node temporary files are
never queried; `recoverIncompleteWrites` can explicitly reclaim abandoned old
temporary files. A deletion generation prevents in-flight reads/puts from
republishing cleared hot results. Physical power-loss durability is not promised
for disposable caches.

Verification: `npm test -- tests/cache07.test.ts` and
`CACHE_BROWSER_OUTPUT=artifacts/runs/phase-07/cache-browser.json node --import tsx tests/cache07-browser.ts`.
The browser command loads engine modules in a blank page and changes no game UI.
