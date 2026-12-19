import MiniSearch from 'minisearch'
import { describe, expect, it, vi } from 'vitest'
import FrozenMiniSearch from './FrozenMiniSearch.ts'
import { createFrozenIndexBuilder, freezeFrozenIndexBuilder } from './index.ts'
import {
  executeRaw,
  frozenStoredFields,
  mergedAutoSuggestOptions,
} from './internal/frozenInternals.ts'
import { suggestFromRawResults } from './suggestions.ts'
import { readStoredFieldsWireSection } from './storedFieldsWire.ts'

describe('audit regression suite: flatSearch, storedFields, wire validation, and build parity', () => {
  describe('1. numeric array-index key ordering in result.terms and autoSuggest', () => {
    const docs = [
      { id: 1, title: 'iPhone 15 Pro', body: 'Apple smartphone 2023 model 2' },
      { id: 2, title: 'iPhone 14', body: 'Previous generation 15 discount' },
      { id: 3, title: 'Galaxy 10', body: 'Android phone 2 alpha 15' },
    ]

    it('orders result.terms identically to Object.keys(match) and MiniSearch (2-field 2-col fast loop, general bitMatch, fuzzy/prefix, deferredMatch)', () => {
      const ms = new MiniSearch({
        fields: ['title', 'body'],
        storeFields: ['title', 'body'],
      })
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'body'],
        storeFields: ['title', 'body'],
      })

      // 2-field, 2-column stored-fields specialized loop
      const rExact = frozen.search('iphone 15')
      const mExact = ms.search('iphone 15')
      expect(rExact.map((r) => r.terms)).toEqual(mExact.map((r) => r.terms))
      expect(rExact[0].terms).toEqual(['15', 'iphone'])
      for (const r of rExact) {
        expect(r.terms).toEqual(Object.keys(r.match))
      }

      // Multiple numeric keys + strings
      const rMulti = frozen.search('alpha 15 model 2')
      const mMulti = ms.search('alpha 15 model 2')
      expect(rMulti.map((r) => r.terms)).toEqual(mMulti.map((r) => r.terms))
      for (const r of rMulti) {
        expect(r.terms).toEqual(Object.keys(r.match))
      }

      // Prefix / fuzzy hit-pool path
      const rPrefix = frozen.search('iphone 1', { prefix: true })
      const mPrefix = ms.search('iphone 1', { prefix: true })
      expect(rPrefix.map((r) => r.terms)).toEqual(mPrefix.map((r) => r.terms))
      for (const r of rPrefix) {
        expect(r.terms).toEqual(Object.keys(r.match))
      }

      // Deferred top-K path (single-spec prefix + limit <= 64)
      const rDeferred = frozen.search('1', { prefix: true, limit: 2 })
      for (const r of rDeferred) {
        expect(r.terms).toEqual(Object.keys(r.match))
      }
    })

    it('orders autoSuggest terms and suggestion strings identically to MiniSearch when numeric keys appear', () => {
      const ms = new MiniSearch({
        fields: ['title', 'body'],
        storeFields: ['title'],
      })
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'body'],
        storeFields: ['title'],
      })

      const expectSuggestParity = (query, opts) => {
        const actual = frozen.autoSuggest(query, opts)
        const expected = ms.autoSuggest(query, opts)
        expect(actual.map((s) => s.suggestion)).toEqual(
          expected.map((s) => s.suggestion),
        )
        expect(actual.map((s) => s.terms)).toEqual(expected.map((s) => s.terms))
        for (let i = 0; i < expected.length; i++) {
          expect(actual[i].score).toBeCloseTo(expected[i].score, 6)
        }
        return actual
      }

      const exact = expectSuggestParity('iphone 15')
      expect(exact[0].suggestion).toBe('15 iphone')
      expect(exact[0].terms).toEqual(['15', 'iphone'])

      expectSuggestParity('iphone 1', { prefix: true })
      expectSuggestParity('alpha 15 2', { combineWith: 'OR' })
    })
  })

  describe('2. explicit undefined search options match MiniSearch spread semantics', () => {
    const docs = [
      { id: 1, title: 'Moby Dick', text: 'Call me Ishmael' },
      { id: 2, title: 'War and Peace', text: 'Napoleon and Pierre' },
    ]

    it('respects explicit undefined for maxFuzzy, bm25, boost, and weights', () => {
      const ms = new MiniSearch({ fields: ['title', 'text'] })
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'text'],
      })

      expect(
        frozen.search('Mobi', { fuzzy: 0.2, maxFuzzy: undefined }),
      ).toEqual(ms.search('Mobi', { fuzzy: 0.2, maxFuzzy: undefined }))

      expect(() => frozen.search('Moby', { bm25: undefined })).toThrow()
      expect(() => ms.search('Moby', { bm25: undefined })).toThrow()

      expect(() => frozen.search('Moby', { boost: undefined })).toThrow()
      expect(() => ms.search('Moby', { boost: undefined })).toThrow()

      expect(frozen.search('Mobi', { fuzzy: 0.2, weights: undefined })).toEqual(
        ms.search('Mobi', { fuzzy: 0.2, weights: undefined }),
      )
    })
  })

  describe('4. extra stored-field keys outside storeFields are preserved by search()', () => {
    it('returns extra stored-field keys after fromJSON and binary round-trip', () => {
      const ms = new MiniSearch({
        fields: ['title'],
        storeFields: ['title', 'extra'],
      })
      ms.addAll([
        { id: 1, title: 'Alpha', extra: 'kept-1' },
        { id: 2, title: 'Beta', extra: 'kept-2' },
      ])
      const json = JSON.stringify(ms)

      // Load with narrower storeFields: ['title'] — snapshot still has 'extra'
      const msLoaded = MiniSearch.loadJSON(json, {
        fields: ['title'],
        storeFields: ['title'],
      })
      const frozenFromJson = FrozenMiniSearch.fromJSON(json, {
        fields: ['title'],
        storeFields: ['title'],
      })
      const frozenFromBin = FrozenMiniSearch.loadBinarySync(
        frozenFromJson.saveBinarySync(),
        {
          fields: ['title'],
          storeFields: ['title'],
        },
      )

      expect(frozenFromJson.getStoredFields(1)).toEqual({
        title: 'Alpha',
        extra: 'kept-1',
      })
      expect(frozenFromJson.search('alpha')).toEqual(msLoaded.search('alpha'))
      expect(frozenFromJson.search('alpha')[0].extra).toBe('kept-1')

      expect(frozenFromBin.getStoredFields(1)).toEqual({
        title: 'Alpha',
        extra: 'kept-1',
      })
      expect(frozenFromBin.search('alpha')).toEqual(msLoaded.search('alpha'))
      expect(frozenFromBin.search('alpha')[0].extra).toBe('kept-1')
    })
  })

  describe('5. binary stored-fields validation rejects malformed rows even for >= 8 docs', () => {
    function buildRawStoredFieldsSection(rawJsonRows) {
      const enc = new TextEncoder()
      const nextId = rawJsonRows.length
      const encoded = rawJsonRows.map((r) => enc.encode(r))
      const tableBytes = nextId * 4
      // Heap starts with 1 sentinel byte (0) because rel=0 means missing row
      let heapLen = 1
      const rels = new Uint32Array(nextId)
      for (let i = 0; i < nextId; i++) {
        rels[i] = heapLen
        // 4-byte U32LE length + UTF-8 JSON payload
        heapLen += 4 + encoded[i].length
      }
      const buf = new Uint8Array(tableBytes + heapLen - 1)
      const view = new DataView(buf.buffer)
      for (let i = 0; i < nextId; i++) {
        view.setUint32(i * 4, rels[i], true)
      }
      let pos = tableBytes
      for (let i = 0; i < nextId; i++) {
        view.setUint32(pos, encoded[i].length, true)
        pos += 4
        buf.set(encoded[i], pos)
        pos += encoded[i].length
      }
      return buf
    }

    it('rejects cross-row JSON smuggling and malformed rows in a 12-doc wire section', () => {
      const baseRows = Array.from({ length: 12 }, (_, i) =>
        JSON.stringify({ a: `row-${i}`, b: i }),
      )

      // Sanity check: valid 12-doc wire section parses cleanly into columnar layout
      const validBuf = buildRawStoredFieldsSection(baseRows)
      const validLayout = readStoredFieldsWireSection(
        validBuf,
        0,
        12,
        validBuf.length,
        ['a', 'b'],
      )
      expect(validLayout.kind).toBe('columns')

      // Case A: cross-row JSON smuggling (previously valid when joined as `[row0,row1,...]`)
      const smuggledRows = baseRows.slice()
      smuggledRows[0] = '{"a":"x"},{"a":"y"'
      smuggledRows[1] = ',"b":1}'
      const smuggledBuf = buildRawStoredFieldsSection(smuggledRows)
      expect(() =>
        readStoredFieldsWireSection(smuggledBuf, 0, 12, smuggledBuf.length, [
          'a',
          'b',
        ]),
      ).toThrow()

      // Case B: cross-row smuggling in rows-only mode (`storeFields: []`)
      expect(() =>
        readStoredFieldsWireSection(smuggledBuf, 0, 12, smuggledBuf.length, []),
      ).toThrow()

      // Case C: single truncated row in >= 8 doc section
      const truncatedRows = baseRows.slice()
      truncatedRows[3] = '{"a":"broken"'
      const truncatedBuf = buildRawStoredFieldsSection(truncatedRows)
      expect(() =>
        readStoredFieldsWireSection(truncatedBuf, 0, 12, truncatedBuf.length, [
          'a',
          'b',
        ]),
      ).toThrow()
    })
  })

  describe('6. duplicate field names in fields option match MiniSearch scores and toJSON', () => {
    it('does not write orphan postings when fields contains duplicates', () => {
      const docs = [
        { id: 1, title: 'rust compiler', text: 'fast systems language' },
        { id: 2, title: 'typescript', text: 'rust interop tooling' },
      ]
      const opts = {
        fields: ['title', 'text', 'title'],
        storeFields: ['title'],
      }
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, opts)

      const actual = frozen.search('rust')
      const expected = ms.search('rust')
      expect(actual.length).toBe(expected.length)
      for (let i = 0; i < expected.length; i++) {
        expect(actual[i].id).toBe(expected[i].id)
        expect(actual[i].terms).toEqual(expected[i].terms)
        expect(actual[i].match).toEqual(expected[i].match)
        expect(actual[i].score).toBeCloseTo(expected[i].score, 12)
      }
      // Unique contiguous fieldIds allow snapshot round-trips while preserving duplicate-field scores
      expect(frozen.toJSON().fieldIds).toEqual({ title: 0, text: 1 })
      const relBin = FrozenMiniSearch.loadBinarySync(
        frozen.saveBinarySync(),
        opts,
      )
      expect(relBin.search('rust').map((r) => r.score)).toEqual(
        actual.map((r) => r.score),
      )
    })
  })

  describe('7. multi-field multi-term exact BM25 score bit-for-bit parity', () => {
    it('matches MiniSearch floating-point scores bit-for-bit across multi-field queries', () => {
      const docs = Array.from({ length: 40 }, (_, i) => ({
        id: i,
        title: `alpha beta gamma ${i % 5 === 0 ? 'delta' : 'omega'}`,
        body: `beta delta epsilon alpha ${'filler '.repeat((i % 7) + 1)}`,
        tags: `gamma alpha ${i % 3 === 0 ? 'beta' : 'zeta'}`,
      }))
      const opts = {
        fields: ['title', 'body', 'tags'],
        searchOptions: { boost: { title: 2.3, body: 1.1, tags: 0.7 } },
      }
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, opts)

      for (const q of ['alpha beta', 'alpha beta gamma', 'beta delta gamma']) {
        const expected = ms.search(q)
        const actual = frozen.search(q)
        expect(actual.length).toBe(expected.length)
        for (let i = 0; i < expected.length; i++) {
          expect(actual[i].id).toBe(expected[i].id)
          expect(Object.is(actual[i].score, expected[i].score)).toBe(true)
        }
      }
    })
  })

  describe('8. user callbacks execute at most once even on fast-path bailouts', () => {
    const docs = [
      { id: 1, title: 'alpha beta', text: 'gamma delta' },
      { id: 2, title: 'alpha gamma', text: 'epsilon' },
    ]

    it('never invokes tokenize, processTerm, fuzzy, prefix, or boostTerm twice on bailout', () => {
      const frozen = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'text'],
      })
      const ms = new MiniSearch({ fields: ['title', 'text'] })
      ms.addAll(docs)

      const cases = [
        ['alpha beta', { combineWith: 'AND_NOT' }],
        ['alpha alpha', {}],
        ['alpha beta', { boostDocument: () => 1.5 }],
      ]

      for (const [query, extraOpts] of cases) {
        const fTok = vi.fn((s) => s.split(/\s+/))
        const mTok = vi.fn((s) => s.split(/\s+/))
        const fProc = vi.fn((t) => t.toLowerCase())
        const mProc = vi.fn((t) => t.toLowerCase())
        const fFuzzy = vi.fn(() => false)
        const mFuzzy = vi.fn(() => false)
        const fPrefix = vi.fn(() => false)
        const mPrefix = vi.fn(() => false)
        const fBoost = vi.fn(() => 1)
        const mBoost = vi.fn(() => 1)

        frozen.search(query, {
          ...extraOpts,
          tokenize: fTok,
          processTerm: fProc,
          fuzzy: fFuzzy,
          prefix: fPrefix,
          boostTerm: fBoost,
        })
        ms.search(query, {
          ...extraOpts,
          tokenize: mTok,
          processTerm: mProc,
          fuzzy: mFuzzy,
          prefix: mPrefix,
          boostTerm: mBoost,
        })

        expect(fTok).toHaveBeenCalledTimes(mTok.mock.calls.length)
        expect(fProc).toHaveBeenCalledTimes(mProc.mock.calls.length)
        expect(fFuzzy).toHaveBeenCalledTimes(mFuzzy.mock.calls.length)
        expect(fPrefix).toHaveBeenCalledTimes(mPrefix.mock.calls.length)
        expect(fBoost).toHaveBeenCalledTimes(mBoost.mock.calls.length)
      }

      // autoSuggest with filter bailout
      const fPrefixAs = vi.fn((_t, i, arr) => i === arr.length - 1)
      const mPrefixAs = vi.fn((_t, i, arr) => i === arr.length - 1)
      frozen.autoSuggest('alpha bet', {
        prefix: fPrefixAs,
        filter: (r) => r.id === 1,
      })
      ms.autoSuggest('alpha bet', {
        prefix: mPrefixAs,
        filter: (r) => r.id === 1,
      })
      expect(fPrefixAs).toHaveBeenCalledTimes(mPrefixAs.mock.calls.length)

      // Re-entrant search inside filter (triggers sharedScratchInUse bailout)
      const innerFuzzy = vi.fn(() => false)
      frozen.search('alpha', {
        filter: (r) => {
          if (r.id === 1) {
            frozen.search('beta', { fuzzy: innerFuzzy })
          }
          return true
        },
      })
      expect(innerFuzzy).toHaveBeenCalledTimes(1)
    })
  })

  describe('9. numeric field names follow Object.keys enumeration order', () => {
    it('matches MiniSearch and classic engine for match field order and scores', () => {
      const docs = [
        { id: 1, title: 'alpha beta', 2: 'alpha gamma' },
        { id: 2, title: 'gamma', 2: 'beta' },
      ]
      const opts = { fields: ['title', '2'] }
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const fz = FrozenMiniSearch.fromDocuments(docs, opts)

      const fast = fz.search('alpha')
      const slow = fz.search({ queries: ['alpha'] })
      const expected = ms.search('alpha')
      expect(fast).toEqual(slow)
      expect(fast[0].match.alpha).toEqual(['2', 'title'])
      expect(fast[0].match.alpha).toEqual(expected[0].match.alpha)
      expect(fast[0].score).toBeCloseTo(expected[0].score, 12)
    })
  })

  describe('10. empty stored row {} survives binary load when a later row has extra keys', () => {
    it('preserves {} on getStoredFields and toJSON after binary round-trip', () => {
      const ms = new MiniSearch({
        fields: ['title'],
        storeFields: ['title', 'extra'],
      })
      ms.addAll([
        { id: 1, body: 'x', title: undefined },
        { id: 2, title: 'beta', extra: 'x' },
      ])
      const json = JSON.stringify(ms)
      const fj = FrozenMiniSearch.fromJSON(json, {
        fields: ['title'],
        storeFields: ['title'],
      })
      const fb = FrozenMiniSearch.loadBinarySync(fj.saveBinarySync(), {
        fields: ['title'],
        storeFields: ['title'],
      })
      expect(fj.getStoredFields(1)).toEqual({})
      expect(fb.getStoredFields(1)).toEqual({})
      expect(fb.toJSON().storedFields['0']).toEqual({})
    })
  })

  describe('11. mutating index searchOptions after construction is observed by flatSearch', () => {
    it('reads updated searchOptions.boost identically to the classic engine', () => {
      const boost = { title: 1 }
      const fz = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, title: 'a b', text: 'b' },
          { id: 2, title: 'b', text: 'a a' },
        ],
        { fields: ['title', 'text'], searchOptions: { boost } },
      )
      expect(fz.search('a').map((r) => r.id)).toEqual([2, 1])
      boost.title = 100
      const fast = fz.search('a')
      const slow = fz.search({ queries: ['a'] })
      expect(fast).toEqual(slow)
      expect(fast[0].id).toBe(1)
      expect(fast[0].score).toBeGreaterThan(50)
    })
  })

  describe('12. autoSuggest scores and tie-breaking match classic engine bit-for-bit', () => {
    it('produces identical suggestion order and bit-identical scores vs classic engine', () => {
      const words = [
        'apple',
        'apply',
        'apt',
        'ape',
        'apex',
        'apron',
        'april',
        'apse',
      ]
      const docs = []
      let seed = 7
      const rnd = () =>
        (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
      for (let i = 0; i < 120; i++) {
        const n = 1 + Math.floor(rnd() * 6)
        const ws = []
        for (let j = 0; j < n; j++) {
          ws.push(
            rnd() < 0.5
              ? words[Math.floor(rnd() * words.length)]
              : `filler${Math.floor(rnd() * 20)}`,
          )
        }
        docs.push({ id: i, t: ws.join(' '), u: ws.slice().reverse().join(' ') })
      }
      const fz = FrozenMiniSearch.fromDocuments(docs, { fields: ['t', 'u'] })
      for (const q of ['ap', 'apple ap', 'filler1 ap']) {
        for (const extra of [
          {},
          { combineWith: 'OR' },
          { fuzzy: 0.3, prefix: true },
        ]) {
          const fast = fz.autoSuggest(q, extra)
          const slow = suggestFromRawResults(
            executeRaw(fz, q, mergedAutoSuggestOptions(fz, extra)),
          )
          expect(fast).toEqual(slow)
        }
      }
    })
  })

  describe('13. stored-field key order is preserved when storeFields order differs on load', () => {
    it('preserves original snapshot property order in getStoredFields and search', () => {
      const ms = new MiniSearch({
        fields: ['title'],
        storeFields: ['title', 'cat'],
      })
      ms.addAll([{ id: 1, title: 'alpha', cat: 'c' }])
      const json = JSON.stringify(ms)
      const fz = FrozenMiniSearch.fromJSON(json, {
        fields: ['title'],
        storeFields: ['cat', 'title'],
      })
      const fb = FrozenMiniSearch.loadBinarySync(fz.saveBinarySync(), {
        fields: ['title'],
        storeFields: ['cat', 'title'],
      })
      expect(Object.keys(fz.getStoredFields(1))).toEqual(['title', 'cat'])
      expect(Object.keys(fb.getStoredFields(1))).toEqual(['title', 'cat'])
      expect(JSON.stringify(fz.search('alpha')[0])).toBe(
        JSON.stringify(
          MiniSearch.loadJSON(json, {
            fields: ['title'],
            storeFields: ['cat', 'title'],
          }).search('alpha')[0],
        ),
      )
    })
  })

  describe('14. optional fields missing on row 0 and numeric storeFields keep columnar storage', () => {
    it('keeps columns layout in fromJSON and binary load for optional and numeric storeFields', () => {
      const opts = { fields: ['a'], storeFields: ['a', 'b', 'c'] }
      const docs = [
        { id: 1, a: 'x', c: 'z' },
        { id: 2, a: 'x', b: 'y', c: 'z' },
      ]
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const fj = FrozenMiniSearch.fromJSON(JSON.stringify(ms), opts)
      const fb = FrozenMiniSearch.loadBinarySync(fj.saveBinarySync(), opts)
      expect(frozenStoredFields(fj).kind).toBe('columns')
      expect(frozenStoredFields(fb).kind).toBe('columns')
      expect(fj.getStoredFields(1)).toEqual({ a: 'x', c: 'z' })
      expect(fj.getStoredFields(2)).toEqual({ a: 'x', b: 'y', c: 'z' })

      const numOpts = { fields: ['title'], storeFields: ['title', '2'] }
      const numDocs = Array.from({ length: 5 }, (_, i) => ({
        id: i,
        title: `t${i}`,
        2: `n${i}`,
      }))
      const fNum = FrozenMiniSearch.fromDocuments(numDocs, numOpts)
      const fNumBin = FrozenMiniSearch.loadBinarySync(
        fNum.saveBinarySync(),
        numOpts,
      )
      expect(frozenStoredFields(fNum).kind).toBe('columns')
      expect(frozenStoredFields(fNumBin).kind).toBe('columns')
      expect(fNumBin.getStoredFields(1)).toEqual({ 2: 'n1', title: 't1' })
    })
  })

  describe('15. -0 score sorts identically to +0 on large hit sets', () => {
    it('matches classic engine when boostTerm returns -0 with 600 hits', () => {
      const docs = Array.from({ length: 600 }, (_, i) => ({
        id: i,
        a: i === 0 ? 'x' : `zz${i % 3 ? '' : ' zz'}`,
      }))
      const fz = FrozenMiniSearch.fromDocuments(docs, { fields: ['a'] })
      const opts = { boostTerm: (t) => (t === 'x' ? -0 : 1) }
      const fast = fz.search('x zz', opts)
      const classic = fz.search({ queries: ['x zz'] }, opts)
      expect(fast.slice(0, 5).map((r) => [r.id, r.score])).toEqual(
        classic.slice(0, 5).map((r) => [r.id, r.score]),
      )
      expect(fast[0].score).toBeGreaterThan(0)
    })
  })

  describe('16. index-level searchOptions tokenize/processTerm undefined or null throw like MiniSearch', () => {
    it('throws identically to MiniSearch and classic engine for undefined and null', () => {
      const docs = [{ id: 1, t: 'alpha' }]
      for (const v of [undefined, null]) {
        const opts = {
          fields: ['t'],
          searchOptions: { tokenize: v, processTerm: v },
        }
        const fz = FrozenMiniSearch.fromDocuments(docs, opts)
        const ms = new MiniSearch(opts)
        ms.addAll(docs)
        expect(() => fz.search('alpha')).toThrow()
        expect(() => ms.search('alpha')).toThrow()
      }
    })
  })

  describe('17. Object.prototype field names never match field 0 on fromJSON indexes', () => {
    it('returns empty results for fields: ["constructor"] across search, matchIds, and autoSuggest', () => {
      const ms = new MiniSearch({ fields: ['title'], storeFields: ['title'] })
      ms.addAll([
        { id: 1, title: 'alpha beta' },
        { id: 2, title: 'alpha gamma' },
      ])
      const json = JSON.stringify(ms)
      const fz = FrozenMiniSearch.fromJSON(json, {
        fields: ['title'],
        storeFields: ['title'],
      })
      const msLoaded = MiniSearch.loadJSON(json, {
        fields: ['title'],
        storeFields: ['title'],
      })

      expect(fz.search('alpha', { fields: ['constructor'] })).toEqual(
        msLoaded.search('alpha', { fields: ['constructor'] }),
      )
      expect(fz.search('alpha', { fields: ['constructor'] })).toEqual([])
      expect(fz.matchIds('alpha', { fields: ['constructor'] })).toEqual([])
      expect(fz.autoSuggest('alp', { fields: ['constructor'] })).toEqual([])
    })
  })

  describe('18. freezeFrozenIndexBuilder succeeds after failed add() at power-of-2 boundary', () => {
    it('does not throw fieldLengthMatrix size mismatch when extractField throws on doc 64', () => {
      let calls = 0
      const builder = createFrozenIndexBuilder({
        fields: ['title'],
        storeFields: ['title'],
        extractField: (doc, fieldName) => {
          if (fieldName === 'title' && doc.id === 64) {
            calls++
            throw new Error('boom at 64')
          }
          return doc[fieldName]
        },
      })
      for (let i = 0; i < 64; i++) {
        builder.add({ id: i, title: `doc ${i}` })
      }
      expect(() => builder.add({ id: 64, title: 'fails' })).toThrow(
        'boom at 64',
      )
      expect(calls).toBe(1)
      const frozen = freezeFrozenIndexBuilder(builder)
      expect(frozen.search('doc').length).toBe(64)
    })
  })

  describe('19. negative zero (-0) score preserved on multi-term flatSearch queries', () => {
    it('preserves Object.is(score, -0) identically to classic engine on multi-field multi-term queries', () => {
      const docs = [
        { id: 1, title: 'alpha', body: 'beta' },
        { id: 2, title: 'alpha', body: 'gamma' },
      ]
      const fz = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'body'],
      })
      const opts = { boostTerm: () => -0 }
      const fast = fz.search('alpha beta', opts)
      const classic = fz.search({ queries: ['alpha beta'] }, opts)
      expect(fast.length).toBe(classic.length)
      for (let i = 0; i < classic.length; i++) {
        expect(Object.is(fast[i].score, classic[i].score)).toBe(true)
      }
    })
  })

  describe('20. NaN scores return the same matched document set without throwing', () => {
    it('matches classic engine document set and total when scores contain NaN', () => {
      const docs = Array.from({ length: 40 }, (_, i) => ({
        id: i,
        a: i % 2 === 0 ? 'x' : 'y',
      }))
      const fz = FrozenMiniSearch.fromDocuments(docs, { fields: ['a'] })
      const opts = { boostTerm: (t) => (t === 'x' ? Number.NaN : 1) }

      const fast = fz.search('x y', opts)
      const classic = fz.search({ queries: ['x y'] }, opts)
      expect(new Set(fast.map((r) => r.id))).toEqual(
        new Set(classic.map((r) => r.id)),
      )

      const fastPage = fz.searchPage('x y', { ...opts, offset: 5, limit: 10 })
      const classicPage = fz.searchPage(
        { queries: ['x y'] },
        { ...opts, offset: 5, limit: 10 },
      )
      expect(fastPage.total).toBe(classicPage.total)
      expect(fastPage.results.length).toBe(10)
    })
  })

  describe('21. empty fields stay on flatSearch and NaN/Infinity scores never invoke callbacks twice', () => {
    it('invokes boostTerm/prefix once per term even on NaN or Infinity overflow', () => {
      const docs = [
        { id: 1, title: 'alpha' },
        { id: 2, title: 'alpha beta' },
      ]
      const fz = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'body'],
      })

      const btNan = vi.fn((t) => (t === 'alpha' ? Number.NaN : 1))
      const prefNan = vi.fn(() => false)
      fz.search('alpha beta', { boostTerm: btNan, prefix: prefNan })
      expect(btNan).toHaveBeenCalledTimes(2)
      expect(prefNan).toHaveBeenCalledTimes(2)

      const btInf = vi.fn(() => 1e308)
      fz.search('alpha', { boostTerm: btInf, boost: { title: 1e308 } })
      expect(btInf).toHaveBeenCalledTimes(1)

      const btPage = vi.fn((t) => (t === 'alpha' ? Number.NaN : 1))
      fz.searchPage('alpha beta', { boostTerm: btPage, offset: 0, limit: 1 })
      expect(btPage).toHaveBeenCalledTimes(2)

      const btAs = vi.fn((t) => (t === 'alpha' ? Number.NaN : 1))
      fz.autoSuggest('alpha beta', { boostTerm: btAs })
      expect(btAs).toHaveBeenCalledTimes(2)
    })
  })

  describe('22. unified flatSearch handles re-entrant queries, AND_NOT+boostDocument, and duplicate terms', () => {
    it('matches MiniSearch for re-entrant boostDocument, AND_NOT with boostDocument, and duplicate terms', () => {
      const docs = [
        { id: 1, title: 'cat dog', text: 'alpha beta' },
        { id: 2, title: 'cat bird', text: 'alpha gamma' },
        { id: 3, title: 'dog fish', text: 'beta gamma' },
      ]
      const ms = new MiniSearch({
        fields: ['title', 'text'],
        storeFields: ['title'],
      })
      ms.addAll(docs)
      const frozen = FrozenMiniSearch.fromDocuments(docs, {
        fields: ['title', 'text'],
        storeFields: ['title'],
      })

      // Duplicate query terms (OR and AND)
      expect(frozen.search('cat cat', { combineWith: 'OR' })).toEqual(
        ms.search('cat cat', { combineWith: 'OR' }),
      )
      expect(frozen.search('cat cat', { combineWith: 'AND' })).toEqual(
        ms.search('cat cat', { combineWith: 'AND' }),
      )

      // AND_NOT with boostDocument
      const boostFn = (id, term) => (id === 1 && term === 'dog' ? 0 : 2)
      expect(
        frozen.search('cat dog', {
          combineWith: 'AND_NOT',
          boostDocument: boostFn,
        }),
      ).toEqual(
        ms.search('cat dog', {
          combineWith: 'AND_NOT',
          boostDocument: boostFn,
        }),
      )

      // Re-entrant search inside boostDocument (exercises map-lookup scratch path)
      const reentrant = frozen.search('cat', {
        boostDocument: (id) => {
          const sub = frozen.search('bird', { limit: 1 })
          return sub.length > 0 && id === 2 ? 3 : 1
        },
      })
      expect(reentrant.map((r) => r.id)).toEqual([2, 1])
    })
  })

  describe('23. r4 audit regressions: falsy boostDocument, stored score, matchIds callbacks/bm25, queryTerms order, edge inputs', () => {
    it('treats falsy boostDocument (false, 0, "") as no boost across search, searchPage, autoSuggest, and matchIds', () => {
      const docs = [
        { id: 1, title: 'star wars' },
        { id: 2, title: 'star trek' },
      ]
      const ms = new MiniSearch({ fields: ['title'] })
      ms.addAll(docs)
      const fz = FrozenMiniSearch.fromDocuments(docs, { fields: ['title'] })
      for (const bd of [false, 0, '']) {
        expect(fz.search('star', { boostDocument: bd })).toEqual(
          ms.search('star', { boostDocument: bd }),
        )
        expect(
          fz.searchPage('star', { limit: 10, boostDocument: bd }).results,
        ).toEqual(ms.search('star', { boostDocument: bd }))
        expect(fz.autoSuggest('sta', { boostDocument: bd })).toEqual(
          ms.autoSuggest('sta', { boostDocument: bd }),
        )
        expect(fz.matchIds('star', { boostDocument: bd })).toEqual([1, 2])
      }
    })

    it('sorts unbounded search and full searchPage after stored field named score overwrites BM25 score', () => {
      const docs = [
        { id: 'm1', title: 'star wars star', score: 2 },
        { id: 'm2', title: 'star trek', score: 9 },
        { id: 'm3', title: 'lone star state of mind', score: 5 },
      ]
      const opts = { fields: ['title'], storeFields: ['title', 'score'] }
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const fz = FrozenMiniSearch.fromDocuments(docs, opts)
      expect(fz.search('star').map((r) => r.id)).toEqual(
        ms.search('star').map((r) => r.id),
      )
      expect(
        fz.searchPage('star', { limit: 10 }).results.map((r) => r.id),
      ).toEqual(ms.search('star').map((r) => r.id))
    })

    it('invokes matchIds callbacks once even with boostDocument or re-entrancy, and ignores bm25: undefined', () => {
      const docs = [
        { id: 1, title: 'alpha beta' },
        { id: 2, title: 'beta gamma' },
      ]
      const fz = FrozenMiniSearch.fromDocuments(docs, { fields: ['title'] })
      const tok = vi.fn((s) => s.split(/\s+/))
      const proc = vi.fn((t) => t.toLowerCase())
      const pref = vi.fn(() => false)
      const fuz = vi.fn(() => false)
      const bt = vi.fn(() => 1)
      expect(
        fz.matchIds('alpha beta', {
          tokenize: tok,
          processTerm: proc,
          prefix: pref,
          fuzzy: fuz,
          boostTerm: bt,
          boostDocument: () => 1,
          bm25: undefined,
        }),
      ).toEqual([1, 2])
      expect(tok).toHaveBeenCalledTimes(1)
      expect(proc).toHaveBeenCalledTimes(2)
      expect(pref).toHaveBeenCalledTimes(2)
      expect(fuz).toHaveBeenCalledTimes(2)
      expect(bt).toHaveBeenCalledTimes(2)

      expect(fz.search('', { bm25: undefined })).toEqual([])
      expect(fz.search('zzz', { bm25: undefined })).toEqual([])
      expect(fz.autoSuggest('zzz', { bm25: undefined })).toEqual([])
    })

    it('preserves first-match queryTerms order with matchInfo: false when a query term repeats', () => {
      const docs = [
        { id: 1, title: 'york newark' },
        { id: 2, title: 'new york' },
      ]
      const opts = {
        fields: ['title'],
        searchOptions: { prefix: (_t, i, terms) => i === terms.length - 1 },
      }
      const ms = new MiniSearch(opts)
      ms.addAll(docs)
      const fz = FrozenMiniSearch.fromDocuments(docs, opts)
      const noMatch = fz.search('new york new', { matchInfo: false })
      const expected = ms.search('new york new')
      expect(noMatch.find((r) => r.id === 1).queryTerms).toEqual(
        expected.find((r) => r.id === 1).queryTerms,
      )
      expect(noMatch.find((r) => r.id === 1).queryTerms).toEqual([
        'york',
        'new',
      ])
    })

    it('preserves -0 in autoSuggest single-exact-term shortcut', () => {
      const fz = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, title: 'apple' },
          { id: 2, title: 'apple pie' },
        ],
        { fields: ['title'] },
      )
      const sug = fz.autoSuggest('apple', {
        prefix: false,
        boostTerm: () => -0,
      })
      expect(Object.is(sug[0].score, -0)).toBe(true)
    })

    it('handles iterable tokenize, non-string stringifyField, numeric/duplicate storeFields, toJSON(key), and duplicate-fields failed add()', () => {
      const fzSet = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, title: 'alpha beta' },
          { id: 2, title: 'alpha gamma' },
        ],
        {
          fields: ['title'],
          tokenize: (s) => new Set(s.split(/\s+/)),
          searchOptions: { tokenize: (s) => s.split(/\s+/) },
        },
      )
      expect(fzSet.search('alpha').length).toBe(2)

      expect(() =>
        FrozenMiniSearch.fromDocuments([{ id: 1, year: 2020 }], {
          fields: ['year'],
          stringifyField: (v) => v,
        }),
      ).toThrow(TypeError)

      const fzNum = FrozenMiniSearch.fromDocuments(
        [{ id: 1, title: 'hello', 0: 'zero' }],
        { fields: ['title'], storeFields: [0, 'title'] },
      )
      expect(fzNum.getStoredFields(1)).toEqual({ 0: 'zero', title: 'hello' })

      const fzDup = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, text: 'alpha', title: 'T1' },
          { id: 2, text: 'alpha beta' },
        ],
        { fields: ['text'], storeFields: ['title', 'title'] },
      )
      const reloaded = FrozenMiniSearch.loadBinarySync(fzDup.saveBinarySync(), {
        fields: ['text'],
      })
      expect(reloaded.getStoredFields(2)).toEqual({})

      const keyed = {
        toJSON(k) {
          return `key=${k}`
        },
      }
      const fzKeyed = FrozenMiniSearch.fromDocuments(
        [{ id: 1, text: 'alpha', a: keyed, b: 'x' }],
        { fields: ['text'], storeFields: ['a', 'b'] },
      )
      const reloadedKeyed = FrozenMiniSearch.loadBinarySync(
        fzKeyed.saveBinarySync(),
        { fields: ['text'], storeFields: ['a', 'b'] },
      )
      expect(reloadedKeyed.getStoredFields(1)).toEqual({ a: 'key=a', b: 'x' })

      const b = createFrozenIndexBuilder({
        fields: ['title', 'body', 'title'],
        extractField: (doc, f) => {
          if (doc.id === 2 && f === 'body') throw new Error('boom')
          return doc[f]
        },
      })
      b.add({ id: 1, title: 'alpha', body: 'beta' })
      expect(() => b.add({ id: 2, title: 'gamma', body: 'delta' })).toThrow(
        'boom',
      )
      b.add({ id: 3, title: 'gamma', body: 'eps' })
      const built = freezeFrozenIndexBuilder(b)
      expect(
        built
          .search('gamma')
          .map((r) => r.id)
          .sort(),
      ).toEqual([2, 3])

      const snap = fzNum.toJSON()
      snap.storedFields['0'] = 'not-an-object'
      expect(() =>
        FrozenMiniSearch.fromJSON(JSON.stringify(snap), {
          fields: ['title'],
          storeFields: ['title'],
        }),
      ).toThrow(/storedFields row/)
    })

    it('handles boxed String from stringifyField, Date/function toJSON(key), classic falsy boostDocument, and null stored rows in fromJSON', () => {
      const fzBoxed = FrozenMiniSearch.fromDocuments(
        [{ id: 1, title: 'alpha beta' }],
        { fields: ['title'], stringifyField: (v) => Object(String(v)) },
      )
      expect(fzBoxed.search('alpha').map((r) => r.id)).toEqual([1])

      const dOwn = new Date(0)
      dOwn.toJSON = (k) => `own=${k}`
      class SubDate extends Date {
        toJSON(k) {
          return `sub=${k}`
        }
      }
      const fnVal = () => {}
      fnVal.toJSON = (k) => `fn=${k}`
      const fzToJson = FrozenMiniSearch.fromDocuments(
        [{ id: 1, text: 'alpha', a: dOwn, b: new SubDate(0), c: fnVal }],
        { fields: ['text'], storeFields: ['a', 'b', 'c'] },
      )
      const relToJson = FrozenMiniSearch.loadBinarySync(
        fzToJson.saveBinarySync(),
        { fields: ['text'], storeFields: ['a', 'b', 'c'] },
      )
      expect(relToJson.getStoredFields(1)).toEqual({
        a: 'own=a',
        b: 'sub=b',
        c: 'fn=c',
      })

      const fzClassic = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, title: 'star wars' },
          { id: 2, title: 'star trek' },
        ],
        { fields: ['title'] },
      )
      expect(
        fzClassic.matchIds({ queries: ['star'] }, { boostDocument: false }),
      ).toEqual([1, 2])
      expect(
        fzClassic
          .search(
            { combineWith: 'AND_NOT', queries: ['star', 'trek'] },
            { boostDocument: false },
          )
          .map((r) => r.id),
      ).toEqual([1])

      const snap = fzClassic.toJSON()
      snap.storedFields['0'] = null
      const fzNullSingle = FrozenMiniSearch.fromJSON(JSON.stringify(snap), {
        fields: ['title'],
        storeFields: ['title'],
      })
      expect(fzNullSingle.getStoredFields(1)).toEqual({})
      expect(
        FrozenMiniSearch.loadBinarySync(fzNullSingle.saveBinarySync(), {
          fields: ['title'],
          storeFields: ['title'],
        }).getStoredFields(1),
      ).toEqual({})
      const fzNullMulti = FrozenMiniSearch.fromJSON(JSON.stringify(snap), {
        fields: ['title'],
        storeFields: ['title', 'other'],
      })
      expect(fzNullMulti.getStoredFields(1)).toBeNull()
      expect(fzNullMulti.toJSON().storedFields['0']).toBeNull()

      const bigIntProto = BigInt.prototype
      const origDesc = Object.getOwnPropertyDescriptor(bigIntProto, 'toJSON')
      try {
        Object.defineProperty(bigIntProto, 'toJSON', {
          value(k) {
            return `big:${k}:${this.toString()}`
          },
          configurable: true,
          writable: true,
        })
        const fzBig = FrozenMiniSearch.fromDocuments(
          [{ id: 1, text: 'alpha', a: 5n }],
          { fields: ['text'], storeFields: ['a'] },
        )
        const relBig = FrozenMiniSearch.loadBinarySync(fzBig.saveBinarySync(), {
          fields: ['text'],
          storeFields: ['a'],
        })
        expect(relBig.getStoredFields(1)).toEqual({ a: 'big:a:5' })
      } finally {
        if (origDesc === undefined)
          Reflect.deleteProperty(bigIntProto, 'toJSON')
        else Object.defineProperty(bigIntProto, 'toJSON', origDesc)
      }

      const fzScore = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, title: 'alpha', score: 10 },
          { id: 2, title: 'alpha alpha', score: 5 },
          { id: 3, title: 'alpha', score: 30 },
        ],
        { fields: ['title'], storeFields: ['score'] },
      )
      const fullScore = fzScore.search('alpha')
      expect(fzScore.search('alpha', { limit: 2 })).toEqual(
        fullScore.slice(0, 2),
      )
      expect(fzScore.searchPage('alpha', { offset: 1, limit: 2 })).toEqual({
        results: fullScore.slice(1, 3),
        total: 3,
      })
      expect(fzScore.search({ queries: ['alpha'] }, { limit: 2 })).toEqual(
        fzScore.search({ queries: ['alpha'] }).slice(0, 2),
      )

      const largeDocs = Array.from({ length: 100000 }, (_, i) => ({
        id: i,
        t: i < 3 ? 'common other rare' : 'common other',
      }))
      const fzLarge = FrozenMiniSearch.fromDocuments(largeDocs, {
        fields: ['t'],
      })
      expect(fzLarge.search('rare').map((r) => r.id)).toEqual([0, 1, 2])
      expect(fzLarge.matchIds('common other').length).toBe(100000)
      expect(fzLarge.search('rare').map((r) => r.id)).toEqual([0, 1, 2])
      expect(fzLarge.matchIds('rare')).toEqual([0, 1, 2])
    })

    it('handles PR #31 review findings: live multi mutation, pure AND boost, long OR, row toJSON, score null, filter spread, sparse columns, wide fields, classic boost, duplicate fields', () => {
      // 1. Live mutation of exposed multi row cannot bypass __proto__ guard or cached hasScore
      const msProto = new MiniSearch({
        fields: ['title'],
        storeFields: ['label'],
      })
      msProto.addAll([
        { id: 1, title: 'alpha', label: 'a' },
        { id: 2, title: 'alpha', label: 'b' },
      ])
      const fzLive = FrozenMiniSearch.fromJSON(JSON.stringify(msProto), {
        fields: ['title'],
      })
      const exposedRow = fzLive.getStoredFields(1)
      Object.defineProperty(exposedRow, '__proto__', {
        value: { polluted: true },
        enumerable: true,
        configurable: true,
        writable: true,
      })
      exposedRow.score = 999
      const liveHits = fzLive.search('alpha', { limit: 1 })
      expect(liveHits[0].id).toBe(1)
      expect(Object.getPrototypeOf(liveHits[0])).toBe(Object.prototype)
      expect(Object.hasOwn(liveHits[0], '__proto__')).toBe(true)

      // 2. Pure boostDocument on pre-gated flat AND matches MiniSearch (including falsy boosts
      //    on either spec); disjoint AND with bm25: undefined throws like classic
      const andDocs = [
        { id: 1, t: 'alpha beta' },
        { id: 2, t: 'alpha beta' },
        { id: 3, t: 'alpha beta' },
        { id: 4, t: 'alpha' },
      ]
      const fzAnd = FrozenMiniSearch.fromDocuments(andDocs, { fields: ['t'] })
      const msAnd = new MiniSearch({ fields: ['t'] })
      msAnd.addAll(andDocs)
      const pureBoost = (id, term) => {
        if (id === 1 && term === 'alpha') return 0
        if (id === 3 && term === 'beta') return 0
        return id === 2 ? 2.5 : 1
      }
      const flatAndHits = fzAnd.search('alpha beta', {
        combineWith: 'AND',
        boostDocument: pureBoost,
      })
      const msAndHits = msAnd.search('alpha beta', {
        combineWith: 'AND',
        boostDocument: pureBoost,
      })
      expect(flatAndHits).toEqual(msAndHits)
      expect(flatAndHits.map((r) => r.id)).toEqual([2])
      expect(() =>
        fzAnd.search('alpha beta', { combineWith: 'AND', bm25: undefined }),
      ).toThrow()

      // 3. Long OR query with thousands of misses stays fast and exact
      const fzOne = FrozenMiniSearch.fromDocuments([{ id: 1, t: 'hit' }], {
        fields: ['t'],
      })
      const misses = Array.from({ length: 2000 }, (_, i) => `miss${i}`).join(
        ' ',
      )
      const longHits = fzOne.search(`hit ${misses}`)
      expect(longHits.map((r) => r.id)).toEqual([1])

      // 4. Columnar wire encoder invokes row-level toJSON and reads nested toJSON getter once
      const fzRowToJson = FrozenMiniSearch.fromDocuments(
        [
          {
            id: 1,
            text: 'alpha',
            title: 'original',
            toJSON() {
              return { title: 'serialized' }
            },
          },
        ],
        { fields: ['text'], storeFields: ['title', 'toJSON'] },
      )
      const relRowToJson = FrozenMiniSearch.loadBinarySync(
        fzRowToJson.saveBinarySync(),
        { fields: ['text'], storeFields: ['title', 'toJSON'] },
      )
      expect(relRowToJson.getStoredFields(1)).toEqual({ title: 'serialized' })

      let getterReads = 0
      const probe = {}
      Object.defineProperty(probe, 'toJSON', {
        get() {
          getterReads++
          return (k) => `k=${k}`
        },
        enumerable: true,
      })
      const fzGetter = FrozenMiniSearch.fromDocuments(
        [{ id: 1, text: 'alpha', p: probe }],
        { fields: ['text'], storeFields: ['p'] },
      )
      fzGetter.saveBinarySync()
      expect(getterReads).toBe(1)

      // 5. Stored score: null keeps classic search and searchPage consistent
      const nullScoreDocs = [
        { id: 0, t: 'alpha', score: null },
        { id: 1, t: 'alpha', score: 1 },
        { id: 2, t: 'alpha', score: 1 },
      ]
      const fzNullScore = FrozenMiniSearch.fromDocuments(nullScoreDocs, {
        fields: ['t'],
        storeFields: ['score'],
      })
      const classicAll = fzNullScore.search(
        { queries: ['alpha'] },
        { filter: () => true },
      )
      const classicPage = fzNullScore.searchPage(
        { queries: ['alpha'] },
        { limit: 1, filter: () => true },
      )
      expect(classicPage.results).toEqual(classicAll.slice(0, 1))
      expect(classicAll[0].id).toBe(1)

      // 6. Flat filter respects spread semantics (ignores non-enumerable, reads getter once)
      const fzFilt = FrozenMiniSearch.fromDocuments(
        [
          { id: 0, t: 'alpha' },
          { id: 1, t: 'alpha' },
        ],
        { fields: ['t'] },
      )
      const nonEnumOpts = {}
      Object.defineProperty(nonEnumOpts, 'filter', {
        value: () => false,
        enumerable: false,
      })
      expect(fzFilt.search('alpha', nonEnumOpts).map((r) => r.id)).toEqual([
        0, 1,
      ])
      let filterReads = 0
      const getterOpts = { limit: 1 }
      Object.defineProperty(getterOpts, 'filter', {
        get() {
          const n = filterReads++
          return (r) => r.id === n
        },
        enumerable: true,
      })
      expect(fzFilt.searchPage('alpha', getterOpts).results[0].id).toBe(0)
      expect(filterReads).toBe(1)

      // 8. Wide requested fields list (> 65535) reports exact field name without Uint16 wrap
      const fzWide = FrozenMiniSearch.fromDocuments(
        [{ id: 1, f0: 'alpha', f1: 'beta' }],
        { fields: ['f0', 'f1'] },
      )
      const wideFields = new Array(65537).fill('f1')
      wideFields[65536] = 'f0'
      const wideHits = fzWide.search('alpha', { fields: wideFields })
      expect(wideHits[0].match.alpha).toEqual(['f0'])

      // 11. Classic two-phase AND does not invoke boostDocument twice on survivors
      const twoPhaseDocs = Array.from({ length: 4096 }, (_, i) => ({
        id: i,
        t: i === 4095 ? 'alpha beta' : 'alpha',
      }))
      const fzTwoPhase = FrozenMiniSearch.fromDocuments(twoPhaseDocs, {
        fields: ['t'],
      })
      let survivorCalls = 0
      fzTwoPhase.search(
        { queries: ['alpha beta'], combineWith: 'AND' },
        {
          boostDocument: (id) => {
            if (id === 4095) survivorCalls++
            return 1
          },
        },
      )
      expect(survivorCalls).toBe(2)

      // 13. Duplicate indexed fields round-trip cleanly through binary and fromJSON
      const fzDup = FrozenMiniSearch.fromDocuments(
        [{ id: 1, t: 'alpha beta' }],
        { fields: ['t', 't'] },
      )
      const relDupBin = FrozenMiniSearch.loadBinarySync(
        fzDup.saveBinarySync(),
        { fields: ['t', 't'] },
      )
      expect(relDupBin.search('alpha')[0].score).toBe(
        fzDup.search('alpha')[0].score,
      )
      const relDupJson = FrozenMiniSearch.fromJSON(JSON.stringify(fzDup), {
        fields: ['t', 't'],
      })
      expect(relDupJson.search('alpha')[0].score).toBe(
        fzDup.search('alpha')[0].score,
      )

      // 2nd review: broad AND with pure boostDocument uses pre-gate (does not invoke boostDocument
      // on non-intersecting docs), field-restricted bm25: undefined, row toJSON returning undefined,
      // Proxy + Date.prototype.toJSON, partial processTerm failure, classic AND single-tokenization
      const broadDocs = Array.from({ length: 4096 }, (_, i) => ({
        id: i,
        t: i === 1 ? 'common rare' : 'common',
      }))
      const fzBroad = FrozenMiniSearch.fromDocuments(broadDocs, {
        fields: ['t'],
      })
      let broadCalls = 0
      const broadHits = fzBroad.search('common rare', {
        combineWith: 'AND',
        boostDocument: (id) => {
          broadCalls++
          return id === 1 ? 2 : 1
        },
      })
      expect(broadHits.map((r) => r.id)).toEqual([1])
      expect(broadCalls).toBe(2)

      const fzFieldBm25 = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, f0: 'alpha', f1: 'other' },
          { id: 2, f0: 'other', f1: 'beta' },
        ],
        { fields: ['f0', 'f1'] },
      )
      expect(
        fzFieldBm25.search('alpha beta', {
          combineWith: 'AND',
          fields: ['f1'],
          bm25: undefined,
        }),
      ).toEqual([])

      const fzUndefToJson = FrozenMiniSearch.fromDocuments(
        [{ id: 1, t: 'alpha', title: 'x', toJSON: () => undefined }],
        { fields: ['t'], storeFields: ['title', 'toJSON'] },
      )
      const relUndefToJson = FrozenMiniSearch.loadBinarySync(
        fzUndefToJson.saveBinarySync(),
        { fields: ['t'], storeFields: ['title', 'toJSON'] },
      )
      expect(relUndefToJson.getStoredFields(1)).toBeUndefined()

      const throwingProxy = new Proxy(
        { x: 1 },
        {
          getPrototypeOf() {
            throw new Error('boom')
          },
        },
      )
      const fzProxy = FrozenMiniSearch.fromDocuments(
        [{ id: 1, t: 'alpha', p: throwingProxy }],
        { fields: ['t'], storeFields: ['p'] },
      )
      expect(
        FrozenMiniSearch.loadBinarySync(fzProxy.saveBinarySync(), {
          fields: ['t'],
          storeFields: ['p'],
        }).getStoredFields(1),
      ).toEqual({ p: { x: 1 } })

      // Throwing tokenizer does not leak previous doc's terms and freeze() succeeds cleanly
      const bThrowTok = createFrozenIndexBuilder({
        fields: ['t'],
        tokenize: (text) => {
          if (text === 'boom') throw new Error('tok boom')
          return text.split(' ')
        },
      })
      bThrowTok.add({ id: 0, t: 'alpha' })
      expect(() => bThrowTok.add({ id: 1, t: 'boom' })).toThrow('tok boom')
      const fzThrowTok = freezeFrozenIndexBuilder(bThrowTok)
      expect(fzThrowTok.search('alpha').map((r) => r.id)).toEqual([0])

      // Classic engine reads field lengths >= 2^31 as unsigned 32-bit (>>> 0), matching flat & MiniSearch
      const flSnap = FrozenMiniSearch.fromDocuments([{ id: 1, t: 'alpha' }], {
        fields: ['t'],
      }).toJSON()
      flSnap.fieldLength['0'] = [0x80000000]
      flSnap.averageFieldLength = [0x80000000]
      const fzBigFl = FrozenMiniSearch.fromJSON(JSON.stringify(flSnap), {
        fields: ['t'],
      })
      const flatBigFl = fzBigFl.search('alpha')
      const classicBigFl = fzBigFl.search({ queries: ['alpha'] })
      expect(classicBigFl[0].score).toBeCloseTo(flatBigFl[0].score, 12)

      // Classic AND with duplicate branch text invokes tokenizer independently per slot,
      // and nested AND tokenizes each leaf once
      let tokCalls = 0
      const fzClassicTok = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, t: 'alpha beta gamma' },
          { id: 2, t: 'alpha beta' },
        ],
        { fields: ['t'] },
      )
      let xFlip = 0
      const dupBranchHits = fzClassicTok.search(
        { combineWith: 'AND', queries: ['alpha', 'x', 'x'] },
        {
          tokenize: (s) => {
            tokCalls++
            if (s === 'x') return [xFlip++ === 0 ? 'beta' : 'gamma']
            return s.split(' ')
          },
        },
      )
      expect(dupBranchHits.map((r) => r.id)).toEqual([1])
      expect(tokCalls).toBe(3)

      let nestedTokCalls = 0
      fzClassicTok.search(
        {
          combineWith: 'AND',
          queries: [
            'alpha',
            { combineWith: 'AND', queries: ['beta', 'gamma'] },
          ],
        },
        {
          tokenize: (s) => {
            nestedTokCalls++
            return s.split(' ')
          },
        },
      )
      expect(nestedTokCalls).toBe(3)

      // Reusing the same nested QueryCombination object under different fields must not alias cache
      const sharedInner = { queries: ['alpha'] }
      const fzReuse = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, a: 'alpha', b: 'alpha' },
          { id: 2, a: 'alpha', b: 'other' },
          { id: 3, a: 'other', b: 'alpha' },
        ],
        { fields: ['a', 'b'] },
      )
      const reuseHits = fzReuse.search({
        combineWith: 'AND',
        queries: [
          { fields: ['a'], queries: [sharedInner] },
          { fields: ['b'], queries: [sharedInner] },
        ],
      })
      expect(reuseHits.map((r) => r.id)).toEqual([1])

      // Multi-layout row whose toJSON returns undefined saves and reloads cleanly
      const fzMultiUndefToJson = FrozenMiniSearch.fromDocuments(
        [{ id: 1, t: 'alpha', toJSON: () => undefined }],
        { fields: ['t'], storeFields: ['toJSON', '__proto__'] },
      )
      const relMultiUndefToJson = FrozenMiniSearch.loadBinarySync(
        fzMultiUndefToJson.saveBinarySync(),
        { fields: ['t'], storeFields: ['toJSON', '__proto__'] },
      )
      expect(relMultiUndefToJson.getStoredFields(1)).toBeUndefined()
    })

    test('ranking ignores stale scores after a broader OR query', () => {
      const docs = Array.from({ length: 900 }, (_, id) => ({
        id,
        t: id < 400 ? 'common' : 'alpha beta',
      }))
      const index = FrozenMiniSearch.fromDocuments(docs, { fields: ['t'] })
      const expected = index.search({ queries: ['common'] })
      index.search('common alpha beta', { limit: 1 })
      expect(index.search('common', { limit: 10 })).toEqual(
        expected.slice(0, 10),
      )
      for (const offset of [10, 300]) {
        expect(index.searchPage('common', { offset, limit: 10 })).toEqual({
          total: expected.length,
          results: expected.slice(offset, offset + 10),
        })
      }
    })

    test('direct single-field exact and OR fast paths + lazy spec scratch match classic oracle', () => {
      // Multi-field index queried with a single-field projection exercises fieldCount > 1
      // in both scoreSingleExactTermFast and scoreDirectOrSingleField.
      const multiDocs = Array.from({ length: 1200 }, (_, i) => ({
        id: i,
        title: i % 5 === 0 ? 'alpha gamma' : 'other',
        body:
          i % 2 === 0
            ? i % 3 === 0
              ? 'alpha beta delta'
              : 'alpha epsilon'
            : i % 7 === 0
              ? 'beta zeta'
              : 'delta theta',
      }))
      const fzMulti = FrozenMiniSearch.fromDocuments(multiDocs, {
        fields: ['title', 'body'],
        storeFields: ['title'],
      })

      // Single-field index > INITIAL_MATCH_CAP where multi-term OR hits matchCap growth & nextId clamping
      const singleDocs = Array.from({ length: 2048 }, (_, i) => ({
        id: i,
        t:
          i % 3 === 0
            ? 'alpha beta gamma'
            : i % 2 === 0
              ? 'alpha delta'
              : 'beta gamma',
      }))
      const fzSingle = FrozenMiniSearch.fromDocuments(singleDocs, {
        fields: ['t'],
        storeFields: ['t'],
      })

      const checkParity = (index, query, opts = {}) => {
        const flat = index.search(query, opts)
        const classic = index.search({ queries: [query] }, opts)
        expect(flat).toEqual(classic)
      }

      // 1. Single-field exact (numFields === 1, fieldCount === 1 and fieldCount > 1)
      checkParity(fzSingle, 'alpha')
      checkParity(fzSingle, 'alpha', { limit: 10 })
      checkParity(fzSingle, 'alpha', { matchInfo: false })
      checkParity(fzMulti, 'alpha', { fields: ['body'] })
      checkParity(fzMulti, 'alpha', { fields: ['body'], limit: 10 })

      // 2. Direct single-field multi-term OR: normal, first term missing, fieldCount > 1, large overlap
      checkParity(fzSingle, 'alpha beta gamma')
      checkParity(fzSingle, 'alpha beta gamma', { limit: 10 })
      checkParity(fzSingle, 'missing alpha beta')
      checkParity(fzSingle, 'missing1 missing2 gamma')
      checkParity(fzMulti, 'alpha beta delta', { fields: ['body'] })
      checkParity(fzMulti, 'missing beta zeta', { fields: ['body'], limit: 15 })

      // 3. Duplicate terms & mixed exact/prefix (must fall back cleanly to general path and grow specCap lazily)
      checkParity(fzSingle, 'alpha alpha beta')
      checkParity(fzSingle, 'alpha gam', {
        prefix: (term) => term === 'gam',
      })
      checkParity(fzSingle, 'alph', { prefix: true })
      checkParity(fzSingle, 'alpha', { fuzzy: 0.2 })
      checkParity(fzMulti, 'alpha beta', { fields: ['title', 'body'] })
      checkParity(fzSingle, 'alpha beta', { combineWith: 'AND_NOT' })
      checkParity(fzSingle, 'alpha gam', {
        combineWith: 'AND_NOT',
        prefix: true,
      })

      // 4. Unsigned 32-bit fieldLength (>= 2^31) on direct multi-term OR
      const flSnap = FrozenMiniSearch.fromDocuments(
        [
          { id: 1, t: 'alpha beta' },
          { id: 2, t: 'beta' },
        ],
        { fields: ['t'] },
      ).toJSON()
      flSnap.fieldLength['0'] = [0x80000000]
      flSnap.fieldLength['1'] = [0x80000000]
      flSnap.averageFieldLength = [0x80000000]
      const fzBigFlOr = FrozenMiniSearch.fromJSON(JSON.stringify(flSnap), {
        fields: ['t'],
      })
      checkParity(fzBigFlOr, 'alpha beta')
    })

    test('score qualification: signed zeros, boosts, extreme floats, 31/32 terms, ties, and state transitions around 511/512/513', () => {
      const assertExactOracle = (index, query, opts = {}) => {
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

      // 31 and 32 distinct terms (crossing the useBitTermMask / useBitMatch <= 31 boundary)
      const vocab = Array.from({ length: 34 }, (_, i) => `term${i}`)
      const termDocs = Array.from({ length: 60 }, (_, i) => ({
        id: i,
        t: `${vocab[i % 34]} ${vocab[(i + 7) % 34]} ${vocab[(i + 13) % 34]}`,
        extra: vocab[(i + 3) % 34],
      }))
      const fz32 = FrozenMiniSearch.fromDocuments(termDocs, {
        fields: ['t', 'extra'],
        storeFields: ['t'],
      })
      const q31 = vocab.slice(0, 31).join(' ')
      const q32 = vocab.slice(0, 32).join(' ')
      assertExactOracle(fz32, q31, { fields: ['t'] })
      assertExactOracle(fz32, q32, { fields: ['t'] })
      assertExactOracle(fz32, q31, { fields: ['t'], limit: 10 })
      assertExactOracle(fz32, q32, { fields: ['t'], limit: 10 })

      // Signed zeros (-0 / +0), extreme admissible boosts, and score ties
      const tieDocs = Array.from({ length: 20 }, (_, i) => ({
        id: i,
        t: i < 10 ? 'same pair' : 'same other',
        u: i % 2 === 0 ? 'same' : 'other',
      }))
      const fzTie = FrozenMiniSearch.fromDocuments(tieDocs, {
        fields: ['t', 'u'],
      })
      for (const opts of [
        { fields: ['t'], bm25: { k: 1.2, b: 0.75, d: -0 }, boost: { t: -0 } },
        { fields: ['t'], boost: { t: 1e-12 } },
        { fields: ['t'], boost: { t: 1e12 } },
        { fields: ['t', 'u'], boost: { t: 3.5, u: 0.25 } },
        { fields: ['t'], weights: { prefix: 0.35, fuzzy: 0.15 }, prefix: true },
      ]) {
        assertExactOracle(fzTie, 'same', opts)
        assertExactOracle(fzTie, 'same pair', opts)
        assertExactOracle(fzTie, 'absent same pair', opts)
      }

      // Buffer boundary around INITIAL_MATCH_CAP (511 / 512 / 513) with alternating modes + reentrancy
      for (const n of [511, 512, 513]) {
        const docs = Array.from({ length: n }, (_, i) => ({
          id: i,
          t:
            i % 2 === 0
              ? 'common even alpha'
              : i % 3 === 0
                ? 'common odd beta'
                : 'common gamma',
        }))
        const fz = FrozenMiniSearch.fromDocuments(docs, {
          fields: ['t'],
          storeFields: ['t'],
        })
        assertExactOracle(fz, 'common')
        assertExactOracle(fz, 'common', { limit: 10 })
        assertExactOracle(fz, 'common even alpha')
        assertExactOracle(fz, 'common even alpha', { limit: 10 })
        assertExactOracle(fz, 'common alpha', { combineWith: 'AND' })
        assertExactOracle(fz, 'common even', { combineWith: 'AND_NOT' })
        assertExactOracle(fz, 'alp', { prefix: true })
        assertExactOracle(fz, 'alpha', { fuzzy: 0.2 })
        assertExactOracle(fz, 'common alpha', {
          boostDocument: (id) => (id % 5 === 0 ? 0 : 1.5),
        })
        assertExactOracle(fz, 'common', { matchInfo: false, limit: 15 })
        expect(fz.matchIds('common alpha', { combineWith: 'AND' })).toEqual(
          fz.search('common alpha', { combineWith: 'AND' }).map((r) => r.id),
        )
        const page = fz.searchPage('common even', { offset: 5, limit: 10 })
        const full = fz.search('common even')
        expect(page.total).toBe(full.length)
        expect(page.results).toEqual(full.slice(5, 15))
        expect(fz.autoSuggest('comm', { fuzzy: 0.2 }).length).toBeGreaterThan(0)

        // Reentrant search inside filter callback (exercises sharedScratchInUse bailout)
        const reentrant = fz.search('common', {
          limit: 5,
          filter: (r) =>
            r.id % 2 === 0 && fz.search('alpha', { limit: 1 }).length === 1,
        })
        expect(reentrant.length).toBe(5)
      }
    })
  })
})
