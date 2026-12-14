import {
  defaultFrozenLoadOptions,
  SPACE_OR_PUNCTUATION,
} from './searchDefaults'
import FrozenMiniSearch, {
  createFrozenIndexBuilder,
  freezeFrozenIndexBuilder,
} from './index'
import {
  collectFieldTermFreqsFromFieldInto,
  isDefaultTokenize,
  tokenizeDefaultInto,
} from './indexingCore'

const PARITY_CASES = [
  '',
  'hello',
  'hello world',
  'a  b',
  '::a',
  'a::',
  'a ',
  '  ',
  'foo-bar baz',
  'CIS 10 mg',
  'comprimé pelliculé',
  'lorem—ipsum',
  'one\ntwo',
  'tab\there',
]

function freqMapFromSplit(text, fieldName, processTerm) {
  const freqs = new Map()
  for (const token of text.split(SPACE_OR_PUNCTUATION)) {
    const processed = processTerm(token, fieldName)
    if (Array.isArray(processed)) {
      for (const t of processed) {
        freqs.set(t, (freqs.get(t) || 0) + 1)
      }
    } else if (processed) {
      freqs.set(processed, (freqs.get(processed) || 0) + 1)
    }
  }
  return freqs
}

function mapToObject(map) {
  return Object.fromEntries(
    [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])),
  )
}

describe('indexingCore default tokenizer', () => {
  test('tokenizeDefaultInto matches split(SPACE_OR_PUNCTUATION)', () => {
    const out = []
    for (const text of PARITY_CASES) {
      tokenizeDefaultInto(out, text)
      expect(out).toEqual(text.split(SPACE_OR_PUNCTUATION))
    }
  })

  test('tokenizeDefaultInto matches split for every code point in every position', () => {
    const out = []
    const mismatches = []
    const check = (text) => {
      tokenizeDefaultInto(out, text)
      const expected = text.split(SPACE_OR_PUNCTUATION)
      if (
        out.length !== expected.length ||
        out.some((t, i) => t !== expected[i])
      ) {
        mismatches.push(text)
      }
    }
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const ch = String.fromCodePoint(cp)
      check(`a${ch}b`)
      if (cp < 0x10000) check(`${ch}${ch}`)
    }
    for (const lone of ['\ud800', '\udbff', '\udc00', '\udfff']) {
      for (const neighbor of [
        'a',
        ' ',
        ',',
        '\u3001',
        '\ud83d\ude00',
        '\ud800',
        '\udc00',
        '',
      ]) {
        check(`${lone}${neighbor}`)
        check(`${neighbor}${lone}`)
        check(`x${neighbor}${lone}${neighbor}y`)
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([])
  })

  test('tokenizeDefaultInto matches split on random mixed-script text', () => {
    const alphabet = [
      'a',
      'Z',
      '7',
      ' ',
      '\u00a0',
      ',',
      '.',
      '-',
      '_',
      '\n',
      '\r',
      '\t',
      'é',
      '—',
      '…',
      '日',
      '本',
      '\u3000',
      '\u3001',
      'ж',
      '«',
      '»',
      '\u2028',
      '\ud83d\ude00',
      '\ud800',
      '\udc00',
      '𝔸',
    ]
    let seed = 12345
    const rand = () => {
      seed = (seed * 1103515245 + 12345) >>> 0
      return seed / 0x100000000
    }
    const out = []
    for (let round = 0; round < 5000; round++) {
      let text = ''
      const len = Math.floor(rand() * 24)
      for (let i = 0; i < len; i++)
        text += alphabet[Math.floor(rand() * alphabet.length)]
      tokenizeDefaultInto(out, text)
      expect(out).toEqual(text.split(SPACE_OR_PUNCTUATION))
    }
  })

  test('collectFieldTermFreqsFromFieldInto matches split for default and custom-equivalent tokenizers', () => {
    const fieldName = 'txt'
    const processTerm = (term) => term.toLowerCase()
    const equivalentTokenize = (text) => text.split(SPACE_OR_PUNCTUATION)
    const tokenScratch = []
    const rawTokenScratch = new Set()
    const localFreqs = new Map()

    for (const text of PARITY_CASES) {
      const expected = freqMapFromSplit(text, fieldName, processTerm)
      const tokens = text.split(SPACE_OR_PUNCTUATION)
      const unique = collectFieldTermFreqsFromFieldInto(
        localFreqs,
        rawTokenScratch,
        tokenScratch,
        defaultFrozenLoadOptions.tokenize,
        text,
        fieldName,
        processTerm,
      )
      expect(mapToObject(localFreqs)).toEqual(mapToObject(expected))
      expect(unique.fieldLength).toBe(new Set(tokens).size)
      expect(unique.indexedTermCount).toBe(expected.size)

      const fromTwoPhase = collectFieldTermFreqsFromFieldInto(
        localFreqs,
        rawTokenScratch,
        tokenScratch,
        equivalentTokenize,
        text,
        fieldName,
        processTerm,
      )
      expect(fromTwoPhase.fieldLength).toBe(unique.fieldLength)
      expect(fromTwoPhase.indexedTermCount).toBe(unique.indexedTermCount)
      expect(mapToObject(localFreqs)).toEqual(mapToObject(expected))
    }
  })

  test('isDefaultTokenize accepts only the default tokenizer reference', () => {
    expect(isDefaultTokenize(FrozenMiniSearch.getDefault('tokenize'))).toBe(
      true,
    )
    const equivalent = (text) => text.split(SPACE_OR_PUNCTUATION)
    expect(isDefaultTokenize(equivalent)).toBe(false)
    expect(isDefaultTokenize((text) => text.split(','))).toBe(false)
  })

  test('custom camelCase tokenizer indexes split terms via fromFieldInto', () => {
    const camelCaseLike = (text) => {
      const tokens = []
      for (const word of text.split(/[\s\-._/:@]+/)) {
        if (!word) continue
        const lower = word.toLowerCase()
        tokens.push(lower)
        const split = word
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
          .split(/\s+/)
          .map((w) => w.toLowerCase())
          .filter((w) => w.length > 0)
        if (split.length > 1) tokens.push(...split)
      }
      return tokens.filter((w) => w.length > 0)
    }
    expect(isDefaultTokenize(camelCaseLike)).toBe(false)

    const localFreqs = new Map()
    const rawTokenScratch = new Set()
    const tokenScratch = []
    const processTerm = (term) => term.toLowerCase()
    const collected = collectFieldTermFreqsFromFieldInto(
      localFreqs,
      rawTokenScratch,
      tokenScratch,
      camelCaseLike,
      'createUser',
      'title',
      processTerm,
    )
    expect(collected.indexedTermCount).toBe(3)
    expect(mapToObject(localFreqs)).toEqual({
      create: 1,
      createuser: 1,
      user: 1,
    })
  })

  test('custom tokenizer returning more tokens than the call stack allows', () => {
    const text = Array.from({ length: 200_000 }, (_, i) => `w${i % 997}`).join(
      ' ',
    )
    const index = FrozenMiniSearch.fromDocuments([{ id: 1, body: text }], {
      fields: ['body'],
      tokenize: (s) => s.split(' '),
    })
    expect(index.search('w0').map((r) => r.id)).toEqual([1])
  })

  test('builder maps both distinct and interleaved duplicate fields to stable fieldIds', () => {
    const docs = [
      { id: 1, a: 'alpha', b: 'beta', c: 'gamma' },
      { id: 2, a: 'delta', b: 'alpha', c: 'beta' },
    ]
    const distinct = FrozenMiniSearch.fromDocuments(docs, {
      fields: ['b', 'a', 'c'],
    })
    expect(
      distinct.search('alpha', { fields: ['a'] }).map((r) => r.id),
    ).toEqual([1])
    expect(
      distinct.search('alpha', { fields: ['b'] }).map((r) => r.id),
    ).toEqual([2])
    expect(
      distinct.search('gamma', { fields: ['c'] }).map((r) => r.id),
    ).toEqual([1])

    const dup = FrozenMiniSearch.fromDocuments(docs, {
      fields: ['b', 'a', 'b', 'c', 'a'],
    })
    const dupA = dup.search('alpha', { fields: ['a'] })
    const dupB = dup.search('alpha', { fields: ['b'] })
    expect(dupA.map((r) => r.id)).toEqual([1])
    expect(dupB.map((r) => r.id)).toEqual([2])
    expect(dup.search('gamma', { fields: ['c'] }).map((r) => r.id)).toEqual([1])
    expect(dupA[0].score).toBeGreaterThan(
      distinct.search('alpha', { fields: ['a'] })[0].score,
    )
  })

  test('mutating options.fields after createFrozenIndexBuilder does not desync fieldIds', () => {
    // Distinct fields reversed after construction (F39-01)
    const distinctFields = ['title', 'body']
    const b1 = createFrozenIndexBuilder({ fields: distinctFields })
    distinctFields.reverse()
    b1.add({ id: 1, title: 'alpha', body: 'beta' })
    const idx1 = freezeFrozenIndexBuilder(b1)
    expect(
      idx1.search('alpha', { fields: ['title'] }).map((r) => r.id),
    ).toEqual([1])
    expect(idx1.search('alpha', { fields: ['body'] }).map((r) => r.id)).toEqual(
      [],
    )
    expect(idx1.search('alpha')[0].match).toEqual({ alpha: ['title'] })

    // Duplicate fields reversed after construction (asymmetric duplicate layout)
    const dupFields = ['title', 'body', 'body']
    const b2 = createFrozenIndexBuilder({ fields: dupFields })
    dupFields.reverse()
    b2.add({ id: 1, title: 'alpha', body: 'beta' })
    const idx2 = freezeFrozenIndexBuilder(b2)
    expect(
      idx2.search('alpha', { fields: ['title'] }).map((r) => r.id),
    ).toEqual([1])
    expect(idx2.search('alpha', { fields: ['body'] }).map((r) => r.id)).toEqual(
      [],
    )
    expect(idx2.search('beta', { fields: ['body'] }).map((r) => r.id)).toEqual([
      1,
    ])

    // Appending an extra field after construction does not corrupt postings
    const pushedFields = ['title', 'body']
    const b3 = createFrozenIndexBuilder({ fields: pushedFields })
    pushedFields.push('extra')
    b3.add({ id: 1, title: 'alpha', body: 'beta', extra: 'gamma' })
    const idx3 = freezeFrozenIndexBuilder(b3)
    expect(
      idx3.search('alpha', { fields: ['title'] }).map((r) => r.id),
    ).toEqual([1])
    expect(idx3.search('gamma')).toEqual([])
  })

  test('builder matches across numeric string field names, absent fields, custom callbacks, and acquisition paths', async () => {
    const docs = [
      { id: 1, 10: 'alpha', 2: 'beta', 0: 'gamma', extra: 'x' },
      { id: 2, 10: 'delta', 0: 'alpha' }, // '2' absent
      { id: 3, 2: 'ALPHA beta', 10: null }, // '0' absent, '10' null
    ]
    for (const fields of [
      ['10', '2', '0'],
      ['10', '2', '10', '0', '2'],
    ]) {
      const opts = {
        fields,
        storeFields: ['10', '2'],
        extractField: (doc, name) => doc[name],
        tokenize: (text) => text.split(/\s+/),
        processTerm: (term) => term.toLowerCase(),
      }
      const fromDocs = FrozenMiniSearch.fromDocuments(docs, opts)
      const builder = createFrozenIndexBuilder(opts)
      for (const d of docs) builder.add(d)
      const fromBuilder = freezeFrozenIndexBuilder(builder)
      async function* stream() {
        for (const d of docs) yield d
      }
      const fromAsync = await FrozenMiniSearch.fromAsyncIterable(stream(), opts)

      expect(JSON.stringify(fromBuilder)).toBe(JSON.stringify(fromDocs))
      expect(JSON.stringify(fromAsync)).toBe(JSON.stringify(fromDocs))
      for (const q of ['alpha', 'beta', 'gamma', 'delta']) {
        expect(fromBuilder.search(q)).toEqual(fromDocs.search(q))
        expect(fromAsync.search(q)).toEqual(fromDocs.search(q))
        for (const f of ['10', '2', '0']) {
          expect(fromBuilder.search(q, { fields: [f] })).toEqual(
            fromDocs.search(q, { fields: [f] }),
          )
        }
      }
    }
  })
})
