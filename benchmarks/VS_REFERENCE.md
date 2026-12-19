# FrozenMiniSearch vs MiniSearch — detailed reference benchmark

Generated from `benchmarks/baselines/reference.json`.

Package **1.14.0** · MiniSearch **7.2.0** · captured **2026-12-19** on an Apple M5 Pro with Node **v26.15.0** · **3** runs per scenario · baseline commit `f3638ba`.

Across this full run, frozen wins on **27/27** search cases. Heap protocol v4 (isolated scenario processes, in-process trials, median+MAD; totalResident = heapUsed + external on both sides) — trend, not exact accounting. Index RAM column shows — for scenarios outside the heap allowlist.

## How to read this

- The summary table links to one collapsible section per scenario.
- `Index RAM` is total resident index memory when heap data is available: `heapUsed + external`, for MiniSearch after `addAll` and for FrozenMiniSearch reloaded with `loadBinarySync` after one query (the serving state). The detailed sections also give the value right after `fromDocuments`, which can include garbage V8 has not collected yet, and leaves out stored strings shared with the input documents.
- `Load JSON` is `MiniSearch.loadJSON` from the same `toJSON` snapshot. `Load binary` is `FrozenMiniSearch.loadBinarySync` after `saveBinarySync`.
- `Freeze import` is the one-time `FrozenMiniSearch.fromJSON` migration path, not the hot binary reload path.
- Detailed search tables use `Frozen p50 delta`: negative means frozen was faster/lower, positive means frozen was slower/higher.
- `Below floor` marks sub-0.1 ms probe rows where percentage ratios are noisier than absolute timings.
- Search levels are benchmark-only internals: L0 = term-index lookup, L1 = frozen `executeQuery`, L2 = full paired `search()`.

## Run context

| Context | Value |
| --- | --- |
| Baseline | `benchmarks/baselines/reference.json` @ `f3638ba` |
| Runtime | Node v26.15.0; MiniSearch 7.2.0; 3 requested runs |
| Surfaces | `build`, `search`, `search-levels`, `save`, `load`, `memory`, `breakdown`, `migrate`, `drift` |
| Search protocol | v2; paired hrtime; batch target 3 ms; 20/50 iterations |
| Heap protocol | v4; 7 trials; totalResident = heapUsed + external; isolated per scenario |


## Summary — all scenarios

| Scenario | Docs | Index RAM | Binary size | Load JSON | Load binary | Freeze import | Search p50 |
|----------|-----:|-----------|------------:|----------:|------------:|--------------:|-----------:|
| [`divina-storeFields`](#scenario-divina-storeFields) | 14,097 | 2.02 vs 16.0 MB (~87% less) | ~73% less | 26 ms | 8.3 ms | 23 ms | ~71% faster |
| [`divina-indexOnly`](#scenario-divina-indexOnly) | 14,097 | 1.12 vs 14.8 MB (~92% less) | ~76% less | 24 ms | 4.1 ms | 23 ms | ~41% faster |
| [`extreme-giantVocabulary`](#scenario-extreme-giantVocabulary) | 50,000 | 1.44 vs 47.2 MB (~97% less) | ~82% less | 52 ms | 9.3 ms | 47 ms | ~58% faster |
| [`extreme-largeDocuments`](#scenario-extreme-largeDocuments) | 5,000 | 23.99 vs 6.6 MB (~-265% less) | ~99% less | 15 ms | 17 ms | 10 ms | ~84% faster |
| [`extreme-manyFields`](#scenario-extreme-manyFields) | 2,000 | 0.40 vs 7.1 MB (~94% less) | ~95% less | 7.1 ms | 0.9 ms | 20 ms | ~75% faster |
| [`extreme-highFrequency`](#scenario-extreme-highFrequency) | 10,000 | 0.32 vs 7.4 MB (~96% less) | ~92% less | 9.4 ms | 0.7 ms | 8.4 ms | ~84% faster |
| [`extreme-overflowFrequency`](#scenario-extreme-overflowFrequency) | 2,000 | 0.04 vs 0.7 MB (~94% less) | ~90% less | 0.7 ms | 0.2 ms | 1.7 ms | ~80% faster |
| [`denseNumericIds-100k`](#scenario-denseNumericIds-100k) | 100,000 | 4.14 vs 91.3 MB (~95% less) | ~83% less | 108 ms | 16 ms | 89 ms | ~80% faster |
| [`genericStringIds-100k`](#scenario-genericStringIds-100k) | 100,000 | 8.40 vs 91.3 MB (~91% less) | ~83% less | 122 ms | 20 ms | 86 ms | ~81% faster |
| [`sparseFields-50kTerms-20Fields`](#scenario-sparseFields-50kTerms-20Fields) | 5,000 | 0.24 vs 5.2 MB (~95% less) | ~91% less | 5.2 ms | 1.1 ms | 12 ms | ~77% faster |
| [`docIdUint16Boundary-65535`](#scenario-docIdUint16Boundary-65535) | 65,535 | 2.40 vs 58.6 MB (~96% less) | ~83% less | 80 ms | 13 ms | 58 ms | ~83% faster |
| [`docIdUint16Boundary-65536`](#scenario-docIdUint16Boundary-65536) | 65,536 | 3.03 vs 58.6 MB (~95% less) | ~84% less | 79 ms | 15 ms | 63 ms | ~83% faster |
| [`saveBinaryAfterNoTerms`](#scenario-saveBinaryAfterNoTerms) | 50,000 | — | ~82% less | 61 ms | 8.6 ms | 53 ms | ~33% faster |

---

## Scenario details

<a id="scenario-divina-storeFields"></a>
<details>
<summary><strong>Divina Commedia — with storeFields</strong> (<code>divina-storeFields</code>) · 14,097 docs · ~95% less RAM · ~73% less binary · ~71% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 14,097 docs; fields `txt`; storeFields `txt` |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 39 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 25 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 22 ms + 23 ms | MiniSearch snapshot migration |
| Save snapshot | 33 ms JSON / 42 ms binary | binary MSv5 |
| Snapshot size | 2.308 MB JSON / 0.635 MB binary | ~73% less |
| Load snapshot | 26 ms JSON / 8.3 ms binary | ~69% less |
| Resident index RAM | 2.02 MB frozen (loadBinarySync, one query) vs 16.0 MB mutable (addAll); 0.81 MB right after fromDocuments | heap-only ~98% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 3.4 µs | 1.2 µs | 5.8 µs | 3.2 µs | 0.36 | -64.7% | 97×50 | yes |
| AND | `inferno paradiso` | 4.3 µs | 600 ns | 4.7 µs | 1.1 µs | 0.15 | -86.0% | 108×50 | yes |
| AND+prefix | `infe para` | 8.5 µs | 1.4 µs | 12.0 µs | 3.0 µs | 0.15 | -83.5% | 43×50 | yes |
| AND+fuzzy | `infern paradis` | 23.3 µs | 5.0 µs | 27.1 µs | 16.3 µs | 0.21 | -78.5% | 23×20 | yes |
| AND_NOT | `inferno paradiso` | 4.9 µs | 1.7 µs | 5.2 µs | 3.5 µs | 0.36 | -65.3% | 111×50 | yes |
| AND_NOT+prefix | `infe para` | 9.6 µs | 3.8 µs | 10.6 µs | 6.8 µs | 0.40 | -60.4% | 28×20 | yes |
| prefix | `infe` | 6.9 µs | 3.0 µs | 8.3 µs | 4.2 µs | 0.43 | -56.5% | 59×50 | yes |
| fuzzy | `infern` | 11.8 µs | 3.6 µs | 13.1 µs | 3.9 µs | 0.30 | -69.5% | 41×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 100 ns → 100 ns | 1.0 µs | 3.0 µs → 900 ns | 0.28 | -70.0% | 97 |
| AND | `inferno` | 100 ns → 100 ns | 2.4 µs | 4.0 µs → 600 ns | 0.15 | -85.0% | 108 |
| AND+prefix | `infe` | 100 ns → 100 ns | 4.4 µs | 8.0 µs → 1.0 µs | 0.12 | -87.5% | 43 |
| AND+fuzzy | `infern` | 100 ns → 100 ns | 6.7 µs | 23.4 µs → 4.8 µs | 0.20 | -79.5% | 23 |
| AND_NOT | `inferno` | 100 ns → 100 ns | 2.1 µs | 4.8 µs → 1.7 µs | 0.34 | -64.6% | 111 |
| AND_NOT+prefix | `infe` | 100 ns → 100 ns | 3.2 µs | 9.6 µs → 3.8 µs | 0.39 | -60.4% | 28 |
| prefix | `infe` | 100 ns → 100 ns | 2.4 µs | 6.9 µs → 3.0 µs | 0.44 | -56.5% | 59 |
| fuzzy | `infern` | 100 ns → 100 ns | 3.0 µs | 11.8 µs → 3.4 µs | 0.29 | -71.2% | 41 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 13,497 terms / 14,097 docs | nextId 14,097 |
| Postings typed arrays | 368.6 KiB (377,490 bytes) | dense, 16-bit doc ids |
| Term index estimate | 232.4 KiB (237,991 bytes) | 17,392 nodes |
| Document metadata | 670.5 KiB (686,635 bytes) | lazy-map, 656.8 KiB (672,538 bytes) stored fields |
| Estimated structured total | 1.24 MiB (1,302,120 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-divina-indexOnly"></a>
<details>
<summary><strong>Divina Commedia — index only</strong> (<code>divina-indexOnly</code>) · 14,097 docs · ~95% less RAM · ~76% less binary · ~41% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 14,097 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 38 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 24 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 21 ms + 23 ms | MiniSearch snapshot migration |
| Save snapshot | 31 ms JSON / 22 ms binary | binary MSv5 |
| Snapshot size | 1.556 MB JSON / 0.375 MB binary | ~76% less |
| Load snapshot | 24 ms JSON / 4.1 ms binary | ~83% less |
| Resident index RAM | 1.12 MB frozen (loadBinarySync, one query) vs 14.8 MB mutable (addAll); 0.70 MB right after fromDocuments | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 2.9 µs | 900 ns | 5.5 µs | 2.2 µs | 0.33 | -69.0% | 177×50 | yes |
| prefix | `infe` | 8.0 µs | 7.0 µs | 11.3 µs | 9.2 µs | 0.88 | -12.5% | 30×20 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 100 ns → 100 ns | 1.0 µs | 2.6 µs → 900 ns | 0.34 | -65.4% | 177 |
| prefix | `infe` | 100 ns → 100 ns | 3.6 µs | 7.4 µs → 3.4 µs | 0.46 | -54.1% | 30 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 13,497 terms / 14,097 docs | nextId 14,097 |
| Postings typed arrays | 368.6 KiB (377,490 bytes) | dense, 16-bit doc ids |
| Term index estimate | 232.4 KiB (237,991 bytes) | 17,392 nodes |
| Document metadata | 13.8 KiB (14,097 bytes) | lazy-map |
| Estimated structured total | 614.8 KiB (629,582 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-extreme-giantVocabulary"></a>
<details>
<summary><strong>Extreme — giant vocabulary (50k unique terms)</strong> (<code>extreme-giantVocabulary</code>) · 50,000 docs · ~79% less RAM · ~82% less binary · ~58% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 50,000 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (105.9 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 51 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 38 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 33 ms + 47 ms | MiniSearch snapshot migration |
| Save snapshot | 50 ms JSON / 34 ms binary | binary MSv5 |
| Snapshot size | 4.207 MB JSON / 0.748 MB binary | ~82% less |
| Load snapshot | 52 ms JSON / 9.3 ms binary | ~82% less |
| Resident index RAM | 1.44 MB frozen (loadBinarySync, one query) vs 47.2 MB mutable (addAll); 10.02 MB right after fromDocuments | heap-only ~82% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique12345` | 900 ns | 700 ns | 1.2 µs | 1.9 µs | 0.79 | -23.7% | 256×50 | yes |
| AND+prefix | `unique1 common` | 24.9 ms | 7.92 ms | 57.8 ms | 9.66 ms | 0.32 | -68.2% | 1×20 | no |
| AND_NOT | `unique1 common` | 8.93 ms | 52.8 µs | 14.4 ms | 65.6 µs | 0.01 | -99.4% | 4×20 | no |
| prefix | `unique1` | 7.07 ms | 4.17 ms | 8.16 ms | 4.98 ms | 0.60 | -41.0% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique12345` | 100 ns → 100 ns | 500 ns | 600 ns → 600 ns | 0.98 | -1.5% | 256 |
| AND+prefix | `unique1` | 100 ns → 0 ns | 10.6 ms | 24.7 ms → 7.78 ms | 0.32 | -68.5% | 1 |
| AND_NOT | `unique1` | 100 ns → 100 ns | 1.9 µs | 8.63 ms → 48.2 µs | 0.01 | -99.4% | 4 |
| prefix | `unique1` | 100 ns → 0 ns | 3.98 ms | 7.17 ms → 4.09 ms | 0.57 | -43.0% | 1 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 50,003 terms / 50,000 docs | nextId 50,000 |
| Postings typed arrays | 878.9 KiB (900,018 bytes) | dense, 16-bit doc ids |
| Term index estimate | 586.0 KiB (600,089 bytes) | 50,005 nodes |
| Document metadata | 48.8 KiB (50,000 bytes) | identity |
| Estimated structured total | 1.48 MiB (1,550,111 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-extreme-largeDocuments"></a>
<details>
<summary><strong>Extreme — large documents (5k × ~5KB, storeFields)</strong> (<code>extreme-largeDocuments</code>) · 5,000 docs · ~96% less RAM · ~99% less binary · ~84% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 5,000 docs; fields `txt`; storeFields `txt` |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 338 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 162 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 5.4 ms + 10 ms | MiniSearch snapshot migration |
| Save snapshot | 21 ms JSON / 72 ms binary | binary MSv5 |
| Snapshot size | 24.341 MB JSON / 0.139 MB binary | ~99% less |
| Load snapshot | 15 ms JSON / 17 ms binary | ~9% slower |
| Resident index RAM | 23.99 MB frozen (loadBinarySync, one query) vs 6.6 MB mutable (addAll); 0.26 MB right after fromDocuments | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `lorem` | 0.91 ms | 0.13 ms | 0.94 ms | 0.29 ms | 0.14 | -85.7% | 1×20 | no |
| AND | `lorem ipsum` | 1.95 ms | 0.33 ms | 2.03 ms | 0.64 ms | 0.17 | -83.1% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `lorem` | 0 ns → 100 ns | 0.20 ms | 0.90 ms → 0.13 ms | 0.14 | -85.9% | 1 |
| AND | `lorem` | 0 ns → 100 ns | 0.67 ms | 1.96 ms → 0.33 ms | 0.17 | -83.0% | 1 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 5,008 terms / 5,000 docs | nextId 5,000 |
| Postings typed arrays | 151.4 KiB (155,032 bytes) | dense, 16-bit doc ids |
| Term index estimate | 58.8 KiB (60,211 bytes) | 5,012 nodes |
| Document metadata | 23.69 MiB (24,843,890 bytes) | identity, 23.69 MiB (24,838,890 bytes) stored fields |
| Estimated structured total | 23.90 MiB (25,059,137 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-extreme-manyFields"></a>
<details>
<summary><strong>Extreme — many fields (2k docs × 10 fields)</strong> (<code>extreme-manyFields</code>) · 2,000 docs · ~94% less RAM · ~95% less binary · ~75% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 2,000 docs; fields `f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`, `f7`, `f8`, `f9`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 14 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 12 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 34 ms + 20 ms | MiniSearch snapshot migration |
| Save snapshot | 29 ms JSON / 5.8 ms binary | binary MSv5 |
| Snapshot size | 0.854 MB JSON / 0.045 MB binary | ~95% less |
| Load snapshot | 7.1 ms JSON / 0.9 ms binary | ~87% less |
| Resident index RAM | 0.40 MB frozen (loadBinarySync, one query) vs 7.1 MB mutable (addAll); 0.41 MB right after fromDocuments | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `sharedterm` | 1.03 ms | 0.15 ms | 1.09 ms | 0.16 ms | 0.14 | -85.6% | 2×20 | no |
| prefix | `share` | 1.04 ms | 0.37 ms | 1.15 ms | 0.44 ms | 0.35 | -64.5% | 2×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `sharedterm` | 0 ns → 100 ns | 0.56 ms | 1.03 ms → 0.15 ms | 0.14 | -85.8% | 2 |
| prefix | `share` | 0 ns → 100 ns | 0.55 ms | 1.04 ms → 0.36 ms | 0.35 | -64.9% | 2 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 2,012 terms / 2,000 docs | nextId 2,000 |
| Postings typed arrays | 352.3 KiB (360,720 bytes) | dense, 16-bit doc ids |
| Term index estimate | 23.6 KiB (24,189 bytes) | 2,014 nodes |
| Document metadata | 19.5 KiB (20,000 bytes) | identity |
| Estimated structured total | 395.5 KiB (404,949 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-extreme-highFrequency"></a>
<details>
<summary><strong>Extreme — high-frequency terms (10k docs)</strong> (<code>extreme-highFrequency</code>) · 10,000 docs · ~95% less RAM · ~92% less binary · ~84% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 10,000 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (expensive search-levels scenario (23.1 ms >= 20 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 18 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 12 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 7.3 ms + 8.4 ms | MiniSearch snapshot migration |
| Save snapshot | 12 ms JSON / 4.3 ms binary | binary MSv5 |
| Snapshot size | 1.079 MB JSON / 0.088 MB binary | ~92% less |
| Load snapshot | 9.4 ms JSON / 0.7 ms binary | ~93% less |
| Resident index RAM | 0.32 MB frozen (loadBinarySync, one query) vs 7.4 MB mutable (addAll); 0.34 MB right after fromDocuments | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 1.65 ms | 0.24 ms | 1.70 ms | 0.36 ms | 0.14 | -85.6% | 1×20 | no |
| AND | `alpha beta` | 3.73 ms | 0.64 ms | 4.43 ms | 1.64 ms | 0.17 | -82.7% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 0 ns → 100 ns | 0.43 ms | 1.66 ms → 0.24 ms | 0.14 | -85.7% | 1 |
| AND | `alpha` | 0 ns → 100 ns | 1.38 ms | 3.77 ms → 0.64 ms | 0.17 | -83.1% | 1 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 258 terms / 10,000 docs | nextId 10,000 |
| Postings typed arrays | 294.5 KiB (301,548 bytes) | dense, 16-bit doc ids |
| Term index estimate | 3.1 KiB (3,217 bytes) | 262 nodes |
| Document metadata | 9.8 KiB (10,000 bytes) | identity |
| Estimated structured total | 307.4 KiB (314,769 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-extreme-overflowFrequency"></a>
<details>
<summary><strong>Extreme — overflow frequencies (&gt;255)</strong> (<code>extreme-overflowFrequency</code>) · 2,000 docs · ~95% less RAM · ~90% less binary · ~80% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 2,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 56 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 33 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 0.3 ms + 1.7 ms | MiniSearch snapshot migration |
| Save snapshot | 0.6 ms JSON / 0.7 ms binary | binary MSv5 |
| Snapshot size | 0.091 MB JSON / 0.009 MB binary | ~90% less |
| Load snapshot | 0.7 ms JSON / 0.2 ms binary | ~66% less |
| Resident index RAM | 0.04 MB frozen (loadBinarySync, one query) vs 0.7 MB mutable (addAll); 0.04 MB right after fromDocuments | heap-only ~98% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 0.37 ms | 76.9 µs | 0.42 ms | 0.12 ms | 0.21 | -79.5% | 3×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 0 ns → 100 ns | 77.3 µs | 0.37 ms → 76.4 µs | 0.21 | -79.2% | 3 |

#### Score drift

| Query | topK | Max abs Δ | Max rel Δ | Missing in frozen topK | Order changed |
| --- | --- | --- | --- | --- | --- |
| `alpha` | 20 | 0.0000 | 0.0% | 0 | no |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 4 terms / 2,000 docs | nextId 2,000 |
| Postings typed arrays | 23.5 KiB (24,016 bytes) | dense, 16-bit doc ids |
| Term index estimate | 66 B (66 bytes) | 5 nodes |
| Document metadata | 2.0 KiB (2,000 bytes) | identity |
| Estimated structured total | 25.5 KiB (26,086 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-denseNumericIds-100k"></a>
<details>
<summary><strong>Dense numeric ids (100k, identity lookup)</strong> (<code>denseNumericIds-100k</code>) · 100,000 docs · ~96% less RAM · ~83% less binary · ~80% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 100,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 111 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 72 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 72 ms + 89 ms | MiniSearch snapshot migration |
| Save snapshot | 113 ms JSON / 171 ms binary | binary MSv5 |
| Snapshot size | 7.003 MB JSON / 1.193 MB binary | ~83% less |
| Load snapshot | 108 ms JSON / 16 ms binary | ~85% less |
| Resident index RAM | 4.14 MB frozen (loadBinarySync, one query) vs 91.3 MB mutable (addAll); 4.14 MB right after fromDocuments | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 16.4 µs | 3.3 µs | 27.2 µs | 4.1 µs | 0.19 | -79.9% | 53×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 100 ns → 100 ns | 4.6 µs | 16.3 µs → 3.1 µs | 0.19 | -81.0% | 53 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 101,001 terms / 100,000 docs | nextId 100,000 |
| Postings typed arrays | 2.20 MiB (2,308,008 bytes) | dense, 32-bit doc ids |
| Term index estimate | 1.93 MiB (2,020,065 bytes) | 101,003 nodes |
| Document metadata | 97.7 KiB (100,000 bytes) | identity |
| Estimated structured total | 4.22 MiB (4,428,077 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-genericStringIds-100k"></a>
<details>
<summary><strong>Generic string ids (100k, lazy-map lookup)</strong> (<code>genericStringIds-100k</code>) · 100,000 docs · ~95% less RAM · ~83% less binary · ~81% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 100,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 118 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 76 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 73 ms + 86 ms | MiniSearch snapshot migration |
| Save snapshot | 118 ms JSON / 169 ms binary | binary MSv5 |
| Snapshot size | 7.575 MB JSON / 1.298 MB binary | ~83% less |
| Load snapshot | 122 ms JSON / 20 ms binary | ~84% less |
| Resident index RAM | 8.40 MB frozen (loadBinarySync, one query) vs 91.3 MB mutable (addAll); 4.91 MB right after fromDocuments | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 19.5 µs | 3.8 µs | 33.5 µs | 7.7 µs | 0.20 | -80.5% | 36×20 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 100 ns → 200 ns | 5.7 µs | 18.0 µs → 3.6 µs | 0.20 | -80.0% | 36 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 101,001 terms / 100,000 docs | nextId 100,000 |
| Postings typed arrays | 2.20 MiB (2,308,008 bytes) | dense, 32-bit doc ids |
| Term index estimate | 1.93 MiB (2,020,065 bytes) | 101,003 nodes |
| Document metadata | 97.7 KiB (100,000 bytes) | lazy-map |
| Estimated structured total | 4.22 MiB (4,428,077 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-sparseFields-50kTerms-20Fields"></a>
<details>
<summary><strong>Sparse fields (5k docs × 20 fields, one active field/doc)</strong> (<code>sparseFields-50kTerms-20Fields</code>) · 5,000 docs · ~95% less RAM · ~91% less binary · ~77% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 5,000 docs; fields `f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`, `f7`, `f8`, `f9`, `f10`, `f11`, `f12`, `f13`, `f14`, `f15`, `f16`, `f17`, `f18`, `f19`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 6.0 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 10 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 6.2 ms + 12 ms | MiniSearch snapshot migration |
| Save snapshot | 8.2 ms JSON / 3.1 ms binary | binary MSv5 |
| Snapshot size | 0.561 MB JSON / 0.049 MB binary | ~91% less |
| Load snapshot | 5.2 ms JSON / 1.1 ms binary | ~78% less |
| Resident index RAM | 0.24 MB frozen (loadBinarySync, one query) vs 5.2 MB mutable (addAll); 0.23 MB right after fromDocuments | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `shared` | 0.87 ms | 0.20 ms | 1.02 ms | 0.32 ms | 0.24 | -76.5% | 2×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `shared` | 0 ns → 100 ns | 0.23 ms | 0.86 ms → 0.20 ms | 0.24 | -76.4% | 2 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 5,002 terms / 5,000 docs | nextId 5,000 |
| Postings typed arrays | 78.3 KiB (80,206 bytes) | sparse, 16-bit doc ids |
| Term index estimate | 58.7 KiB (60,077 bytes) | 5,005 nodes |
| Document metadata | 97.7 KiB (100,000 bytes) | identity |
| Estimated structured total | 234.7 KiB (240,363 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-docIdUint16Boundary-65535"></a>
<details>
<summary><strong>Doc id Uint16 boundary (65535 docs)</strong> (<code>docIdUint16Boundary-65535</code>) · 65,535 docs · ~77% less RAM · ~83% less binary · ~83% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 65,535 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (95.3 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 72 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 48 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 41 ms + 58 ms | MiniSearch snapshot migration |
| Save snapshot | 66 ms JSON / 81 ms binary | binary MSv5 |
| Snapshot size | 5.165 MB JSON / 0.899 MB binary | ~83% less |
| Load snapshot | 80 ms JSON / 13 ms binary | ~84% less |
| Resident index RAM | 2.40 MB frozen (loadBinarySync, one query) vs 58.6 MB mutable (addAll); 13.70 MB right after fromDocuments | heap-only ~81% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 18.0 ms | 3.13 ms | 41.6 ms | 6.57 ms | 0.18 | -82.6% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 100 ns → 100 ns | 5.68 ms | 18.1 ms → 3.19 ms | 0.18 | -82.4% | 1 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 65,538 terms / 65,535 docs | nextId 65,535 |
| Postings typed arrays | 1.13 MiB (1,179,648 bytes) | dense, 16-bit doc ids |
| Term index estimate | 1.25 MiB (1,310,817 bytes) | 65,540 nodes |
| Document metadata | 64.0 KiB (65,535 bytes) | identity |
| Estimated structured total | 2.44 MiB (2,556,004 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-docIdUint16Boundary-65536"></a>
<details>
<summary><strong>Doc id Uint32 boundary (65536 docs)</strong> (<code>docIdUint16Boundary-65536</code>) · 65,536 docs · ~76% less RAM · ~84% less binary · ~83% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 65,536 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (95.6 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 76 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 47 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 43 ms + 63 ms | MiniSearch snapshot migration |
| Save snapshot | 72 ms JSON / 130 ms binary | binary MSv5 |
| Snapshot size | 5.165 MB JSON / 0.804 MB binary | ~84% less |
| Load snapshot | 79 ms JSON / 15 ms binary | ~82% less |
| Resident index RAM | 3.03 MB frozen (loadBinarySync, one query) vs 58.6 MB mutable (addAll); 14.32 MB right after fromDocuments | heap-only ~81% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 18.5 ms | 3.13 ms | 49.0 ms | 29.3 ms | 0.18 | -83.1% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 0 ns → 100 ns | 5.52 ms | 19.2 ms → 3.29 ms | 0.18 | -82.8% | 1 |

#### Memory structure

| Area | Size / count | Detail |
| --- | --- | --- |
| Terms / docs | 65,539 terms / 65,536 docs | nextId 65,536 |
| Postings typed arrays | 1.75 MiB (1,835,032 bytes) | dense, 32-bit doc ids |
| Term index estimate | 1.25 MiB (1,310,837 bytes) | 65,541 nodes |
| Document metadata | 64.0 KiB (65,536 bytes) | identity |
| Estimated structured total | 3.06 MiB (3,211,409 bytes) | postings + term index + document metadata |

</details>

</details>

---

<a id="scenario-saveBinaryAfterNoTerms"></a>
<details>
<summary><strong>saveBinary dictionary rebuild (50k terms)</strong> (<code>saveBinaryAfterNoTerms</code>) · 50,000 docs · ~82% less binary · ~33% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 50,000 docs; fields `txt`; storeFields — |
| Measurement notes | heap skipped: not-in-allowlist |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 58 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 41 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 34 ms + 53 ms | MiniSearch snapshot migration |
| Save snapshot | 60 ms JSON / 32 ms binary | binary MSv5 |
| Snapshot size | 4.207 MB JSON / 0.748 MB binary | ~82% less |
| Load snapshot | 61 ms JSON / 8.6 ms binary | ~86% less |
| Resident index RAM | skipped (not-in-allowlist) | — |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique9999` | 900 ns | 600 ns | 1.3 µs | 1.1 µs | 0.73 | -33.3% | 256×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique9999` | 200 ns → 100 ns | 700 ns | 700 ns → 600 ns | 0.81 | -14.3% | 256 |

#### Memory structure

_Not measured._

</details>

</details>

See [benchmarks/README.md](README.md) for harness profiles, surfaces, and how to record baselines (`pnpm bench:record`).
