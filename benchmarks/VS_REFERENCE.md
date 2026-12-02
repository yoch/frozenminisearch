# FrozenMiniSearch vs MiniSearch — detailed reference benchmark

Generated from `benchmarks/baselines/reference.json`.

Package **1.12.2** · MiniSearch **7.2.0** · captured **2026-10-29** on Node **v24.18.0** · **3** runs per scenario · baseline commit `1340b95`.

Across this full run, frozen wins on **27/27** search cases. Heap protocol v4 (isolated scenario processes, in-process trials, median+MAD; totalResident = heapUsed + external on both sides) — trend, not exact accounting. Index RAM column shows — for scenarios outside the heap allowlist.

## How to read this

- The summary table links to one collapsible section per scenario.
- `Index RAM` is total resident index memory when heap data is available: `heapUsed + external`.
- `Load JSON` is `MiniSearch.loadJSON` from the same `toJSON` snapshot. `Load binary` is `FrozenMiniSearch.loadBinarySync` after `saveBinarySync`.
- `Freeze import` is the one-time `FrozenMiniSearch.fromJSON` migration path, not the hot binary reload path.
- Detailed search tables use `Frozen p50 delta`: negative means frozen was faster/lower, positive means frozen was slower/higher.
- `Below floor` marks sub-0.1 ms probe rows where percentage ratios are noisier than absolute timings.
- Search levels are benchmark-only internals: L0 = term-index lookup, L1 = frozen `executeQuery`, L2 = full paired `search()`.

## Run context

| Context | Value |
| --- | --- |
| Baseline | `benchmarks/baselines/reference.json` @ `1340b95` |
| Runtime | Node v24.18.0; MiniSearch 7.2.0; 3 requested runs |
| Surfaces | `search`, `search-levels`, `memory`, `build`, `save`, `load`, `migrate`, `drift` |
| Search protocol | v2; paired hrtime; batch target 3 ms; 20/50 iterations |
| Heap protocol | v4; 3 trials; totalResident = heapUsed + external; isolated per scenario |


## Summary — all scenarios

| Scenario | Docs | Index RAM | Binary size | Load JSON | Load binary | Freeze import | Search p50 |
|----------|-----:|-----------|------------:|----------:|------------:|--------------:|-----------:|
| [`divina-storeFields`](#scenario-divina-storeFields) | 14,097 | 4.72 vs 16.1 MB (~71% less) | ~71% less | 86 ms | 51 ms | 92 ms | ~44% faster |
| [`divina-indexOnly`](#scenario-divina-indexOnly) | 14,097 | 4.62 vs 14.9 MB (~69% less) | ~75% less | 95 ms | 19 ms | 98 ms | ~38% faster |
| [`extreme-giantVocabulary`](#scenario-extreme-giantVocabulary) | 50,000 | 1.44 vs 47.2 MB (~97% less) | ~81% less | 225 ms | 47 ms | 209 ms | ~51% faster |
| [`extreme-largeDocuments`](#scenario-extreme-largeDocuments) | 5,000 | 0.26 vs 6.6 MB (~96% less) | ~99% less | 43 ms | 75 ms | 48 ms | ~67% faster |
| [`extreme-manyFields`](#scenario-extreme-manyFields) | 2,000 | 0.40 vs 7.1 MB (~94% less) | ~92% less | 29 ms | 4.4 ms | 73 ms | ~59% faster |
| [`extreme-highFrequency`](#scenario-extreme-highFrequency) | 10,000 | 0.33 vs 7.4 MB (~96% less) | ~92% less | 34 ms | 3.8 ms | 47 ms | ~67% faster |
| [`extreme-overflowFrequency`](#scenario-extreme-overflowFrequency) | 2,000 | 0.04 vs 0.7 MB (~94% less) | ~90% less | 3.1 ms | 1.3 ms | 7.4 ms | ~51% faster |
| [`denseNumericIds-100k`](#scenario-denseNumericIds-100k) | 100,000 | 4.14 vs 91.3 MB (~96% less) | ~73% less | 519 ms | 66 ms | 452 ms | ~54% faster |
| [`genericStringIds-100k`](#scenario-genericStringIds-100k) | 100,000 | 4.91 vs 91.3 MB (~95% less) | ~74% less | 583 ms | 91 ms | 431 ms | ~53% faster |
| [`sparseFields-50kTerms-20Fields`](#scenario-sparseFields-50kTerms-20Fields) | 5,000 | 0.24 vs 5.2 MB (~95% less) | ~91% less | 27 ms | 5.5 ms | 58 ms | ~61% faster |
| [`docIdUint16Boundary-65535`](#scenario-docIdUint16Boundary-65535) | 65,535 | 2.39 vs 58.6 MB (~96% less) | ~77% less | 336 ms | 51 ms | 291 ms | ~68% faster |
| [`docIdUint16Boundary-65536`](#scenario-docIdUint16Boundary-65536) | 65,536 | 3.01 vs 58.6 MB (~95% less) | ~74% less | 352 ms | 54 ms | 302 ms | ~72% faster |
| [`saveBinaryAfterNoTerms`](#scenario-saveBinaryAfterNoTerms) | 50,000 | — | ~81% less | 276 ms | 32 ms | 270 ms | ~12% faster |

---

## Scenario details

<a id="scenario-divina-storeFields"></a>
<details>
<summary><strong>Divina Commedia — with storeFields</strong> (<code>divina-storeFields</code>) · 14,097 docs · ~71% less RAM · ~71% less binary · ~44% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 14,097 docs; fields `txt`; storeFields `txt` |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 134 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 115 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 104 ms + 92 ms | MiniSearch snapshot migration |
| Save snapshot | 148 ms JSON / 113 ms binary | binary MSv5 |
| Snapshot size | 2.308 MB JSON / 0.665 MB binary | ~71% less |
| Load snapshot | 86 ms JSON / 51 ms binary | ~40% less |
| Resident index RAM | 4.72 MB frozen vs 16.1 MB mutable (~71% less) | heap-only ~74% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 16.0 µs | 9.9 µs | 32.7 µs | 24.6 µs | 0.68 | -38.1% | 97×50 | yes |
| AND | `inferno paradiso` | 17.8 µs | 15.9 µs | 31.7 µs | 25.7 µs | 0.87 | -10.7% | 108×50 | yes |
| AND+prefix | `infe para` | 49.1 µs | 26.7 µs | 95.7 µs | 52.6 µs | 0.53 | -45.6% | 43×50 | yes |
| AND+fuzzy | `infern paradis` | 0.13 ms | 39.1 µs | 0.23 ms | 81.4 µs | 0.29 | -70.2% | 23×20 | no |
| AND_NOT | `inferno paradiso` | 23.3 µs | 18.1 µs | 40.4 µs | 30.0 µs | 0.76 | -22.3% | 111×50 | yes |
| AND_NOT+prefix | `infe para` | 52.1 µs | 27.3 µs | 68.8 µs | 41.5 µs | 0.51 | -47.6% | 28×20 | yes |
| prefix | `infe` | 37.6 µs | 19.3 µs | 62.7 µs | 31.1 µs | 0.50 | -48.7% | 59×50 | yes |
| fuzzy | `infern` | 59.7 µs | 18.0 µs | 75.3 µs | 22.3 µs | 0.30 | -69.8% | 41×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 500 ns → 600 ns | 6.3 µs | 15.1 µs → 8.3 µs | 0.65 | -45.0% | 97 |
| AND | `inferno` | 300 ns → 300 ns | 20.8 µs | 17.7 µs → 14.7 µs | 0.81 | -16.9% | 108 |
| AND+prefix | `infe` | 300 ns → 300 ns | 26.8 µs | 44.3 µs → 25.7 µs | 0.54 | -42.0% | 43 |
| AND+fuzzy | `infern` | 300 ns → 300 ns | 39.0 µs | 0.13 ms → 36.2 µs | 0.27 | -72.3% | 23 |
| AND_NOT | `inferno` | 300 ns → 300 ns | 18.0 µs | 22.0 µs → 16.3 µs | 0.73 | -25.9% | 111 |
| AND_NOT+prefix | `infe` | 300 ns → 200 ns | 36.8 µs | 50.3 µs → 27.4 µs | 0.53 | -45.5% | 28 |
| prefix | `infe` | 300 ns → 200 ns | 14.6 µs | 37.3 µs → 18.7 µs | 0.48 | -49.9% | 59 |
| fuzzy | `infern` | 300 ns → 200 ns | 14.7 µs | 60.9 µs → 18.2 µs | 0.29 | -70.1% | 41 |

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
<summary><strong>Divina Commedia — index only</strong> (<code>divina-indexOnly</code>) · 14,097 docs · ~69% less RAM · ~75% less binary · ~38% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 14,097 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 122 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 112 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 104 ms + 98 ms | MiniSearch snapshot migration |
| Save snapshot | 125 ms JSON / 56 ms binary | binary MSv5 |
| Snapshot size | 1.556 MB JSON / 0.394 MB binary | ~75% less |
| Load snapshot | 95 ms JSON / 19 ms binary | ~80% less |
| Resident index RAM | 4.62 MB frozen vs 14.9 MB mutable (~69% less) | heap-only ~73% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 13.2 µs | 8.8 µs | 26.9 µs | 15.8 µs | 0.66 | -33.3% | 177×50 | yes |
| prefix | `infe` | 47.6 µs | 27.6 µs | 72.9 µs | 47.8 µs | 0.54 | -42.0% | 30×20 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `inferno` | 400 ns → 300 ns | 6.8 µs | 12.7 µs → 7.8 µs | 0.62 | -38.6% | 177 |
| prefix | `infe` | 300 ns → 300 ns | 24.0 µs | 38.6 µs → 19.2 µs | 0.49 | -50.3% | 30 |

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
<summary><strong>Extreme — giant vocabulary (50k unique terms)</strong> (<code>extreme-giantVocabulary</code>) · 50,000 docs · ~97% less RAM · ~81% less binary · ~51% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 50,000 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (105.9 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 222 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 186 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 203 ms + 209 ms | MiniSearch snapshot migration |
| Save snapshot | 279 ms JSON / 64 ms binary | binary MSv5 |
| Snapshot size | 4.207 MB JSON / 0.800 MB binary | ~81% less |
| Load snapshot | 225 ms JSON / 47 ms binary | ~79% less |
| Resident index RAM | 1.44 MB frozen vs 47.2 MB mutable (~97% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique12345` | 6.5 µs | 4.4 µs | 13.6 µs | 13.8 µs | 0.74 | -32.3% | 256×50 | yes |
| AND+prefix | `unique1 common` | 115.8 ms | 67.0 ms | 146.5 ms | 82.8 ms | 0.58 | -42.2% | 1×20 | no |
| AND_NOT | `unique1 common` | 36.7 ms | 34.6 µs | 42.3 ms | 46.7 µs | 0.00 | -99.9% | 4×20 | no |
| prefix | `unique1` | 44.5 ms | 32.2 ms | 53.7 ms | 38.7 ms | 0.71 | -27.7% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique12345` | 400 ns → 300 ns | 4.9 µs | 4.5 µs → 2.8 µs | 0.63 | -36.5% | 256 |
| AND+prefix | `unique1` | 300 ns → 400 ns | 74.3 ms | 120.5 ms → 65.6 ms | 0.56 | -45.5% | 1 |
| AND_NOT | `unique1` | 200 ns → 200 ns | 17.8 µs | 39.2 ms → 38.9 µs | 0.00 | -99.9% | 4 |
| prefix | `unique1` | 200 ns → 200 ns | 26.7 ms | 46.5 ms → 31.9 ms | 0.68 | -31.4% | 1 |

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
<summary><strong>Extreme — large documents (5k × ~5KB, storeFields)</strong> (<code>extreme-largeDocuments</code>) · 5,000 docs · ~96% less RAM · ~99% less binary · ~67% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 5,000 docs; fields `txt`; storeFields `txt` |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 1320 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 648 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 31 ms + 48 ms | MiniSearch snapshot migration |
| Save snapshot | 99 ms JSON / 452 ms binary | binary MSv5 |
| Snapshot size | 24.341 MB JSON / 0.139 MB binary | ~99% less |
| Load snapshot | 43 ms JSON / 75 ms binary | ~75% slower |
| Resident index RAM | 0.26 MB frozen vs 6.6 MB mutable (~96% less) | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `lorem` | 4.86 ms | 1.47 ms | 7.32 ms | 4.47 ms | 0.30 | -69.8% | 1×20 | no |
| AND | `lorem ipsum` | 9.30 ms | 3.30 ms | 24.0 ms | 18.8 ms | 0.36 | -64.5% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `lorem` | 200 ns → 600 ns | 1.21 ms | 4.95 ms → 1.33 ms | 0.30 | -73.2% | 1 |
| AND | `lorem` | 100 ns → 400 ns | 3.38 ms | 10.3 ms → 3.79 ms | 0.36 | -63.3% | 1 |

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
<summary><strong>Extreme — many fields (2k docs × 10 fields)</strong> (<code>extreme-manyFields</code>) · 2,000 docs · ~94% less RAM · ~92% less binary · ~59% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 2,000 docs; fields `f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`, `f7`, `f8`, `f9`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 60 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 51 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 60 ms + 73 ms | MiniSearch snapshot migration |
| Save snapshot | 245 ms JSON / 5.8 ms binary | binary MSv5 |
| Snapshot size | 0.854 MB JSON / 0.066 MB binary | ~92% less |
| Load snapshot | 29 ms JSON / 4.4 ms binary | ~85% less |
| Resident index RAM | 0.40 MB frozen vs 7.1 MB mutable (~94% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `sharedterm` | 4.05 ms | 1.71 ms | 5.53 ms | 2.11 ms | 0.43 | -57.8% | 2×20 | no |
| prefix | `share` | 4.14 ms | 1.68 ms | 7.67 ms | 2.89 ms | 0.41 | -59.5% | 2×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `sharedterm` | 200 ns → 500 ns | 1.83 ms | 4.06 ms → 1.72 ms | 0.42 | -57.7% | 2 |
| prefix | `share` | 100 ns → 300 ns | 1.79 ms | 3.94 ms → 1.67 ms | 0.42 | -57.6% | 2 |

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
<summary><strong>Extreme — high-frequency terms (10k docs)</strong> (<code>extreme-highFrequency</code>) · 10,000 docs · ~96% less RAM · ~92% less binary · ~67% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 10,000 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (expensive search-levels scenario (23.1 ms >= 20 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 114 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 60 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 34 ms + 47 ms | MiniSearch snapshot migration |
| Save snapshot | 45 ms JSON / 8.4 ms binary | binary MSv5 |
| Snapshot size | 1.079 MB JSON / 0.088 MB binary | ~92% less |
| Load snapshot | 34 ms JSON / 3.8 ms binary | ~89% less |
| Resident index RAM | 0.33 MB frozen vs 7.4 MB mutable (~96% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 9.07 ms | 2.84 ms | 11.1 ms | 3.48 ms | 0.32 | -68.7% | 1×20 | no |
| AND | `alpha beta` | 17.8 ms | 6.21 ms | 33.1 ms | 21.7 ms | 0.34 | -65.2% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 100 ns → 400 ns | 2.23 ms | 8.09 ms → 2.62 ms | 0.31 | -67.6% | 1 |
| AND | `alpha` | 100 ns → 200 ns | 6.85 ms | 20.0 ms → 6.82 ms | 0.35 | -65.9% | 1 |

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
<summary><strong>Extreme — overflow frequencies (&gt;255)</strong> (<code>extreme-overflowFrequency</code>) · 2,000 docs · ~94% less RAM · ~90% less binary · ~51% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 2,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 226 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 141 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 1.5 ms + 7.4 ms | MiniSearch snapshot migration |
| Save snapshot | 2.3 ms JSON / 1.5 ms binary | binary MSv5 |
| Snapshot size | 0.091 MB JSON / 0.009 MB binary | ~90% less |
| Load snapshot | 3.1 ms JSON / 1.3 ms binary | ~57% less |
| Resident index RAM | 0.04 MB frozen vs 0.7 MB mutable (~94% less) | heap-only ~98% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 1.40 ms | 0.69 ms | 1.82 ms | 0.87 ms | 0.49 | -50.8% | 3×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 100 ns → 400 ns | 0.30 ms | 1.39 ms → 0.71 ms | 0.51 | -49.1% | 3 |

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
<summary><strong>Dense numeric ids (100k, identity lookup)</strong> (<code>denseNumericIds-100k</code>) · 100,000 docs · ~96% less RAM · ~73% less binary · ~54% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 100,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 439 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 331 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 690 ms + 452 ms | MiniSearch snapshot migration |
| Save snapshot | 625 ms JSON / 153 ms binary | binary MSv5 |
| Snapshot size | 7.003 MB JSON / 1.867 MB binary | ~73% less |
| Load snapshot | 519 ms JSON / 66 ms binary | ~87% less |
| Resident index RAM | 4.14 MB frozen vs 91.3 MB mutable (~96% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 70.7 µs | 32.6 µs | 0.13 ms | 53.4 µs | 0.45 | -53.9% | 53×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 300 ns → 700 ns | 25.6 µs | 71.1 µs → 30.3 µs | 0.43 | -57.4% | 53 |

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
<summary><strong>Generic string ids (100k, lazy-map lookup)</strong> (<code>genericStringIds-100k</code>) · 100,000 docs · ~95% less RAM · ~74% less binary · ~53% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 100,000 docs; fields `txt`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 476 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 402 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 399 ms + 431 ms | MiniSearch snapshot migration |
| Save snapshot | 865 ms JSON / 335 ms binary | binary MSv5 |
| Snapshot size | 7.575 MB JSON / 1.973 MB binary | ~74% less |
| Load snapshot | 583 ms JSON / 91 ms binary | ~85% less |
| Resident index RAM | 4.91 MB frozen vs 91.3 MB mutable (~95% less) | heap-only ~99% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 77.1 µs | 36.1 µs | 0.16 ms | 63.6 µs | 0.45 | -53.2% | 36×20 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `token42` | 300 ns → 300 ns | 30.1 µs | 68.8 µs → 32.5 µs | 0.47 | -52.8% | 36 |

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
<summary><strong>Sparse fields (5k docs × 20 fields, one active field/doc)</strong> (<code>sparseFields-50kTerms-20Fields</code>) · 5,000 docs · ~95% less RAM · ~91% less binary · ~61% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 5,000 docs; fields `f0`, `f1`, `f2`, `f3`, `f4`, `f5`, `f6`, `f7`, `f8`, `f9`, `f10`, `f11`, `f12`, `f13`, `f14`, `f15`, `f16`, `f17`, `f18`, `f19`; storeFields — |
| Measurement notes | standard run |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 27 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 46 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 24 ms + 58 ms | MiniSearch snapshot migration |
| Save snapshot | 30 ms JSON / 6.5 ms binary | binary MSv5 |
| Snapshot size | 0.561 MB JSON / 0.049 MB binary | ~91% less |
| Load snapshot | 27 ms JSON / 5.5 ms binary | ~80% less |
| Resident index RAM | 0.24 MB frozen vs 5.2 MB mutable (~95% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `shared` | 4.11 ms | 1.60 ms | 5.70 ms | 2.45 ms | 0.37 | -61.1% | 2×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `shared` | 200 ns → 800 ns | 1.12 ms | 4.01 ms → 1.51 ms | 0.38 | -62.2% | 2 |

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
<summary><strong>Doc id Uint16 boundary (65535 docs)</strong> (<code>docIdUint16Boundary-65535</code>) · 65,535 docs · ~96% less RAM · ~77% less binary · ~68% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 65,535 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (95.3 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 289 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 221 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 371 ms + 291 ms | MiniSearch snapshot migration |
| Save snapshot | 428 ms JSON / 82 ms binary | binary MSv5 |
| Snapshot size | 5.165 MB JSON / 1.176 MB binary | ~77% less |
| Load snapshot | 336 ms JSON / 51 ms binary | ~85% less |
| Resident index RAM | 2.39 MB frozen vs 58.6 MB mutable (~96% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 67.0 ms | 21.7 ms | 84.4 ms | 25.1 ms | 0.33 | -67.6% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 200 ns → 700 ns | 13.8 ms | 71.2 ms → 23.3 ms | 0.33 | -67.3% | 1 |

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
<summary><strong>Doc id Uint32 boundary (65536 docs)</strong> (<code>docIdUint16Boundary-65536</code>) · 65,536 docs · ~95% less RAM · ~74% less binary · ~72% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 65,536 docs; fields `txt`; storeFields — |
| Measurement notes | 1/3 runs (very expensive calibrated search (95.6 ms >= 50 ms)) |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 298 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 244 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 366 ms + 302 ms | MiniSearch snapshot migration |
| Save snapshot | 457 ms JSON / 95 ms binary | binary MSv5 |
| Snapshot size | 5.165 MB JSON / 1.345 MB binary | ~74% less |
| Load snapshot | 352 ms JSON / 54 ms binary | ~85% less |
| Resident index RAM | 3.01 MB frozen vs 58.6 MB mutable (~95% less) | heap-only ~100% less |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 72.2 ms | 20.6 ms | 94.6 ms | 30.2 ms | 0.29 | -71.5% | 1×20 | no |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `alpha` | 100 ns → 400 ns | 15.9 ms | 73.9 ms → 24.5 ms | 0.33 | -66.9% | 1 |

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
<summary><strong>saveBinary dictionary rebuild (50k terms)</strong> (<code>saveBinaryAfterNoTerms</code>) · 50,000 docs · ~81% less binary · ~12% faster search p50</summary>

### At a glance

| Property | Value |
| --- | --- |
| Corpus | 50,000 docs; fields `txt`; storeFields — |
| Measurement notes | heap skipped: not-in-allowlist |

### Performance

| Metric | Value | Detail |
| --- | --- | --- |
| Build mutable addAll | 206 ms | MiniSearch baseline build path |
| Build frozen fromDocuments | 169 ms | Direct frozen build path |
| Migrate toJSON → fromJSON | 193 ms + 270 ms | MiniSearch snapshot migration |
| Save snapshot | 446 ms JSON / 58 ms binary | binary MSv5 |
| Snapshot size | 4.207 MB JSON / 0.800 MB binary | ~81% less |
| Load snapshot | 276 ms JSON / 32 ms binary | ~88% less |
| Resident index RAM | skipped (not-in-allowlist) | — |

### Search

| Label | Query | Mutable p50 | Frozen p50 | Mutable p95 | Frozen p95 | Ratio p50 | Frozen delta | Batch×iter | <0.1ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique9999` | 7.3 µs | 6.4 µs | 14.3 µs | 14.3 µs | 0.87 | -12.3% | 256×50 | yes |


<details>
<summary>Diagnostics</summary>

#### Search-level breakdown

| Query label | Term | L0 lookup p50 | L1 frozen p50 | L2 search p50 | L2 ratio | L2 delta | Batch |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | `unique9999` | 600 ns → 200 ns | 4.9 µs | 4.9 µs → 3.4 µs | 0.71 | -30.6% | 256 |

#### Memory structure

_Not measured._

</details>

</details>

See [benchmarks/README.md](README.md) for harness profiles, surfaces, and how to record baselines (`pnpm bench:record`).
