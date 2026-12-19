# Design Notes (developers)

Reference documents for internal mechanisms — **not** included in the public npm API.

| Document | Topic |
|----------|--------|
| [FREQ_ADAPTIVE_RECAP.md](./FREQ_ADAPTIVE_RECAP.md) | Adaptive u8/u16 width for `allFreqs`, BM25 parity, wire flags |
| [AND_GATE_PARAMETERS.md](./AND_GATE_PARAMETERS.md) | AND / AND_NOT gating heuristics (`queryEngineGateLimits.ts`) |
| [NAMING_POSTINGS.md](./NAMING_POSTINGS.md) | Postings / wire naming glossary (internal vs public API) |
| [MEMORY_AUDIT.md](./MEMORY_AUDIT.md) | Retention audit, lifecycle fixes, measurements and remaining allocation pressure |
| [SEARCH_AUDIT.md](./SEARCH_AUDIT.md) | 1.12.0 search/bitset parity, prototype-key fix and retention follow-up |
| [BUN_AOT.md](./BUN_AOT.md) | Compiling with Bun `--aot` (Bun 1.5.0+): commands, speed/size/memory measurements |

These files are **internal developer notes** in the repository only; they are not copied to the published GitHub Pages site.
