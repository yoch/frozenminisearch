# Parity contract — `@yoch/frozenminisearch` vs MiniSearch

## Functional invariants (CI)

- Same result `id` ordering and scores (`toBeCloseTo`, precision 6) for identical `(query, searchOptions)`.
- Same `terms` sets and `match` keys per hit (`terms` array order may differ when scores tie).
- `autoSuggest` scores and term sets within tolerance (suggestion phrase order follows `terms`).
- Options: prefix, fuzzy, wildcard, AND / OR / AND_NOT, filters, boosts, field restrictions.
- Frozen-only `limit`: bounded results equal the unbounded Frozen results sliced to
  `k`, including stable ties, complete scores and metadata. Check upstream
  MiniSearch with an unbounded search followed by `.slice(0, k)` (MiniSearch has no
  `limit`). Filters must be deterministic and must not change scores. Tested in
  [`limit.test.js`](limit.test.js), including gated/naive execution and binary loads.
- Frozen-only `matchIds`: the same documents as an unbounded upstream `search` with the
  same options, in insertion order, including nested combinations, wildcards,
  `fields` and a deterministic `boostDocument`. Index-level options apply to terms
  but not to combination operators, as in `search`. Tested on random queries in
  [`matchIds.test.js`](matchIds.test.js).
- Frozen-only `matchInfo: false`: the same results as Frozen `search` / `searchPage`
  without `terms` and `match`, with bit-identical scores and the same order, in
  gated and naive execution (`src/matchInfo.test.js`).

## Indexing build invariants (CI)

Validated in [`indexing-parity.test.js`](indexing-parity.test.js) — **MiniSearch.addAll** vs **FrozenMiniSearch.fromDocuments** with the same `tokenize`, `processTerm`, and `fields`:

- Same inverted index postings (`term → field → externalDocId → frequency`), modulo freq clamp at 65535.
- Same `averageFieldLength` per field (`toBeCloseTo`, precision 5).
- Field length counts **unique raw tokens** before `processTerm` filtering (MiniSearch semantics).
- Search parity on representative queries per profile (default, camelCase, processTerm, Vocs integration).

`functional-parity.test.js` alone is **not sufficient**: it mostly builds Frozen via internal MiniSearch/snapshot import helpers and compares Frozen-vs-Frozen on `fromDocuments`. Native indexing must be checked against upstream.

`isDefaultTokenize` fast path: only the library default tokenizer **reference** (`defaultFrozenLoadOptions.tokenize`). Custom tokenizers always use the two-phase path.

## Known acceptable drift

- Wildcard: only `FrozenMiniSearch.wildcard` is recognized (strict identity).
  `MiniSearch.wildcard` from the `minisearch` package is a distinct symbol and
  is no longer accepted; callers should use the package's own wildcard.
- Float32 `avgFieldLength` vs Float64 upstream.
- Term frequency clamp (`Uint8` / `Uint16`) on frozen paths vs unbounded maps upstream.
- `fromJSON` / snapshot rebuild: MiniSearch radix sibling order can differ from a live instance after `toJSON` → different `terms` ordering for prefix-heavy hits (scores unchanged).
- `boostDocument` purity on `AND` queries: `boostDocument(id, term, storedFields)` is assumed to be a pure function of its arguments; for `AND` queries, call order and call count are not guaranteed across the flat engine, classic engine, and upstream `MiniSearch`, while results and scores match whenever the boost depends only on the document and term.
- `AND` equal-score tie-breaking: both Frozen engines preserve the first term's document order on exact score ties, whereas upstream `MiniSearch` preserves the last term's order (scores and matched document sets are identical).
- Failed `add()` during `tokenize` or `processTerm`: `FrozenIndexBuilder` buffers each field before committing its postings (unlike MiniSearch, which commits earlier terms of the failing field incrementally before throwing), so terms from the throwing field are not indexed while `freeze()` stays valid.
- Explicit `null` stored rows in hand-edited JSON snapshots: with a single `storeFields` column, `getStoredFields` returns `{}` (where upstream `MiniSearch` returns `null`); with multiple stored fields, `null` rows are preserved by `fromJSON` but omitted on binary `saveBinary`/`loadBinary` round-trips because the MSv5 wire format rejects non-object (`null`) rows.
- Non-finite `NaN` scores (e.g. from a user-supplied `NaN` boost or cancelling `±Infinity` boosts): matched document sets match, and user callbacks execute at most once, but result ordering (including around `NaN`-scored hits) is unspecified across engines and pagination/limit paths, as `NaN` breaks strict weak ordering in both Frozen and upstream `MiniSearch`.
- Node.js and browser search/autosuggest parity for `search`, `autoSuggest`, filters, boosts, prefix/fuzzy (browser via `dist/browser` smoke tests).
- Browser binary snapshots: `saveBinaryAsync` / `loadBinaryAsync` on `Uint8Array` with `raw`, `zlib`, or `auto`; zlib round-trip **Node → browser** and **browser → Node** on a representative corpus.
- zstd write/read remains Node.js-only; browser binary snapshots support only `raw`, `zlib`, and `auto`.

## Out of scope (not blocking)

- PackedRadixTree vs SearchableMap iteration order.
- Internal AND-gate implementation details (oracle: gated vs naive on **frozen** only).
- Literal `__proto__` terms (custom tokenizers only) and stored-field keys keep
  MiniSearch's per-object behaviour: depending on query order the term can be
  missing from `terms` and `match`, and the prototype of `match` or of the result
  can change. Ids and scores match. An indexed field named `__proto__` works as in
  MiniSearch. [`src/prototypeKeys.test.js`](../../src/prototypeKeys.test.js) covers
  the field case and checks that no path modifies `Object.prototype`
  ([#28](https://github.com/yoch/frozenminisearch/pull/28)).

## Reference

Upstream reference: `minisearch` npm package (devDependency). Repo-local parity
and benchmark helpers use `minisearch/SearchableMap` via
`testSupport/upstreamSearchableMap.js`; the former in-tree fork is gone.
