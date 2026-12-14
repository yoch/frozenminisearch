/**
 * Heavy FlatScratch buffer boundary and state-transition qualification (F38-03).
 * Excluded from `pnpm test`; run via `pnpm test:fuzzysearch` or `vitest run dev/internal/`.
 */
import { createHash } from 'node:crypto'
import FrozenMiniSearch from '../../src/FrozenMiniSearch'

function buildCorpus(count, multiField = false) {
  const docs = new Array(count)
  for (let i = 0; i < count; i++) {
    const a = i % 2 === 0 ? 'alpha' : 'beta'
    const b = i % 3 === 0 ? 'gamma' : 'delta'
    const c = i % 1024 === 0 ? 'rare' : 'common'
    docs[i] = multiField
      ? { id: i, f0: `${a} ${c}`, f1: `${b} ${c}` }
      : { id: i, t: `${a} ${b} ${c}` }
  }
  return docs
}

function resultsDigest(results) {
  const hash = createHash('sha256')
  hash.update(String(results.length))
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    const scoreStr = Object.is(r.score, -0) ? '-0' : String(r.score)
    hash.update(
      `\n${r.id}|${scoreStr}|${r.terms.join(',')}|${JSON.stringify(r.match)}`,
    )
  }
  return hash.digest('hex')
}

function assertMatchesOracle(index, query, opts = {}) {
  const flat = index.search(query, opts)
  const classic = index.search({ queries: [query] }, opts)
  expect(flat.length).toBe(classic.length)
  for (let i = 0; i < flat.length; i++) {
    expect(flat[i].id).toBe(classic[i].id)
    expect(Object.is(flat[i].score, classic[i].score)).toBe(true)
    expect(flat[i].terms).toEqual(classic[i].terms)
    expect(flat[i].match).toEqual(classic[i].match)
  }
}

function assertFullDigestMatchesOracle(index, query, opts = {}) {
  const flat = index.search(query, opts)
  const classic = index.search({ queries: [query] }, opts)
  expect(flat.length).toBe(classic.length)
  expect(resultsDigest(flat)).toBe(resultsDigest(classic))
}

describe('flatSearch scratch boundaries and state transitions', () => {
  test('alternates core-only, spec, hit-pool, release, and Map-lookup transitions across all capacity thresholds', () => {
    const smallIndex = FrozenMiniSearch.fromDocuments(buildCorpus(256), {
      fields: ['t'],
      storeFields: ['t'],
    })

    // Thresholds:
    // - 511 / 512 / 513 (INITIAL_MATCH_CAP)
    // - 16383 / 16384 / 16385 (RETAINED_SPEC_CAP)
    // - 42291 (Divina Commedia x3 scale)
    // - 65535 / 65536 / 65537 (Uint16->Uint32 docId widening & RETAINED_MATCH_CAP release boundary)
    // - 131071 / 131072 / 131073 (MAX_SCRATCH_DOCS array-lookup -> Map-lookup transition)
    const sizes = [
      511, 512, 513, 16383, 16384, 16385, 42291, 65535, 65536, 65537, 131071,
      131072, 131073,
    ]

    for (const n of sizes) {
      const index = FrozenMiniSearch.fromDocuments(buildCorpus(n), {
        fields: ['t'],
      })

      // 1. Core-only single exact (numFields === 1, skips stamp/docToPos)
      assertMatchesOracle(index, 'common', { limit: 10 })
      assertMatchesOracle(index, 'rare')

      // 2. Core-only direct multi-term OR (touches all n docs, crosses matchCap & release boundaries)
      assertMatchesOracle(index, 'alpha beta gamma', { limit: 10 })
      assertMatchesOracle(index, 'missing alpha rare', { limit: 10 })

      // 3. General multi-spec path + hit pool (forces lazy specCap & hitPool growth, then release > RETAINED_SPEC_CAP)
      assertMatchesOracle(index, 'alpha alpha gamma', { limit: 10 })
      assertMatchesOracle(index, 'alp gam', { prefix: true, limit: 10 })
      assertMatchesOracle(index, 'rare', { fuzzy: 0.2, limit: 10 })

      // Full-results SHA-256 digest beyond top-10 at key boundary sizes
      if (
        n === 513 ||
        n === 16385 ||
        n === 42291 ||
        n === 65536 ||
        n === 65537 ||
        n === 131073
      ) {
        assertFullDigestMatchesOracle(index, 'alpha')
        assertFullDigestMatchesOracle(index, 'alpha beta gamma')
        assertFullDigestMatchesOracle(index, 'alpha alpha gamma')
      }

      // 4. AND, AND_NOT, boostDocument, filter, matchInfo: false, matchIds, searchPage, autoSuggest
      assertMatchesOracle(index, 'alpha rare', { combineWith: 'AND' })
      assertMatchesOracle(index, 'rare beta', { combineWith: 'AND_NOT' })
      assertMatchesOracle(index, 'rare alpha', {
        combineWith: 'AND',
        boostDocument: (id) => (id % 2048 === 0 ? 2 : 1),
      })
      assertMatchesOracle(index, 'rare', { matchInfo: false })
      expect(index.matchIds('alpha rare', { combineWith: 'AND' })).toEqual(
        index.search('alpha rare', { combineWith: 'AND' }).map((r) => r.id),
      )
      const page = index.searchPage('alpha beta', { offset: 5, limit: 10 })
      expect(page.total).toBe(n)
      expect(page.results.length).toBe(10)
      expect(index.autoSuggest('rar', { fuzzy: 0.2 }).length).toBeGreaterThan(0)

      // 5. Reentrant search inside filter callback + alternating back to small index in same process
      const reentrant = index.search('alpha', {
        limit: 5,
        filter: (r) =>
          smallIndex.search('alpha beta', { limit: 1 }).length === 1 &&
          r.id >= 0,
      })
      expect(reentrant.length).toBe(5)
      expect(reentrant).toEqual(
        index.search({ queries: ['alpha'] }, { limit: 5 }),
      )
      assertMatchesOracle(smallIndex, 'alpha beta')
      assertMatchesOracle(smallIndex, 'alp', { prefix: true })
    }
  }, 60000)

  test('single-field projection on multi-field index matches oracle at 65536 and 131073 boundaries', () => {
    for (const n of [16385, 65536, 131073]) {
      const index = FrozenMiniSearch.fromDocuments(buildCorpus(n, true), {
        fields: ['f0', 'f1'],
      })
      assertMatchesOracle(index, 'common', { fields: ['f0'], limit: 10 })
      assertMatchesOracle(index, 'alpha common', { fields: ['f0'], limit: 10 })
      assertMatchesOracle(index, 'gamma delta', { fields: ['f1'], limit: 10 })
      assertMatchesOracle(index, 'alpha gamma', {
        fields: ['f0', 'f1'],
        limit: 10,
      })
      assertFullDigestMatchesOracle(index, 'alpha common', { fields: ['f0'] })
    }
  }, 60000)
})
