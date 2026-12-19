# Benchmark scripts — commands and environment variables

This document describes the benchmark commands exposed via `package.json`
(thin aliases to the root `Makefile`) and the environment variables that drive them.

## Exposed `package.json` commands

| Command | Makefile target | Underlying entry point | Usage |
|---|---|---|---|
| `pnpm bench` | `make bench` | `benchmarks/framework/cli.mjs` (`dev` profile) | Quick local comparison |
| `pnpm bench:run` | `make bench-run` | `benchmarks/framework/cli.mjs run` | Profiled benchmark run (`compare.js`) |
| `pnpm bench:record` | `make bench-record` | `benchmarks/framework/cli.mjs record` | Capture baseline (`captureBaseline.js`) |
| `pnpm bench:memory` | `make bench-memory` | `benchmarks/framework/runHeapSuite.mjs` | Isolated heap suite |
| `pnpm bench:diff` | `make bench-diff` | `benchmarks/framework/cli.mjs diff` | Compare `latest.json` vs `reference.json` |
| `pnpm bench:micro` | `make bench-micro` | `benchmarks/micro/run.mjs` | Micro-benchmarks |

Legacy `benchmark:*` package aliases and one-off `benchmarks/scripts/*` utilities
were removed as part of the benchmark moratorium cleanup.

## Recommended workflows

### CI regression check

```bash
pnpm bench:record                # default profile (regression)
pnpm bench:diff                  # latest.json vs reference.json
```

### Quick local check

```bash
pnpm bench                       # dev profile
RUNS=1 SEARCH_ITERATIONS=10 BENCH_WARMUP=20 pnpm bench:record
```

## Environment variables

### Set by the Makefile (do not override unless needed)

| Variable | Value | Affected targets |
|---|---|---|
| `NODE_ENV` | `production` | `build`, `build-packed-radix-bench` |
| `PACKED_RADIX_BENCH` | `true` | `build-packed-radix-bench` |
| `--expose-gc` | node flag | all `bench-*` targets |

### Set by `cli.mjs` (profiled interface)

| Variable | Values | Role |
|---|---|---|
| `BENCH_PROFILE` | `dev` \| `regression` \| `vs-reference` | Selected profile |
| `BENCH_SURFACES` | `search,build,heap` (subset) | Surfaces to run |
| `BENCH_USE_REFERENCE` | `1` | Set in `vs-reference` profile |

### Passed by the user (legitimate variability)

| Variable | Default | Role |
|---|---|---|
| `RUNS` | `3` | Number of capture runs |
| `SEARCH_ITERATIONS` | (internal default) | Search iterations per run |
| `BENCH_WARMUP` | (internal default) | Warmup iterations |
| `BENCH_SEARCH_ONLY` | `1` | Skip non-search scenarios |

## Build prerequisites

The `Makefile` declares native dependencies:

- **`dist/es/index.js`** (real file, freshness marker) — rebuilt automatically when any `src/` file or build config changes.
- **`build`** (PHONY, clean rebuild) — run via `make build` for a guaranteed clean rebuild.

## See also

- [`Makefile`](../Makefile) — Available targets (`make help` for a summary).
