import { DocIdBitSet } from './docIdBitSet'
import type { FieldLengthArray } from './fieldLengthMatrix'
import type { FrozenPostingsLayout } from './frozenPostings'
import type { FrozenTermIndex } from './frozenTermIndex'
import type { PackedTermCursor } from './PackedRadixTree/types'
import { normalizeStringQuery, type QueryEngineParams } from './queryEngine'
import { maxFuzzyDistance } from './queryTermRefs'
import {
  assertCombinationOperator,
  bm25Idf,
  byScore,
  collectMatchScores,
  newSearchResult,
  rankedCandidateBatches,
  rankResultPrefix,
  rankResultWindow,
  sortRankIndices,
} from './scoring'
import type {
  MatchInfo,
  SearchOptions,
  SearchPage,
  SearchResult,
  Suggestion,
} from './searchTypes'
import {
  assignStoredFields,
  readStoredFields,
  storedFieldsMayOverwriteScore,
  type StoredFieldsLayout,
} from './storedFieldsLayout'

const INITIAL_MATCH_CAP = 512
const RETAINED_MATCH_CAP = 65536
const RETAINED_SPEC_CAP = 16384
const RETAINED_HIT_CAP = 32768
const MAX_SCRATCH_DOCS = 131072

class FlatScratch {
  stamp: Int32Array
  docToPos: Int32Array
  gen = 0

  matchCap = INITIAL_MATCH_CAP
  matchedDocs = new Int32Array(INITIAL_MATCH_CAP)
  scores = new Float64Array(INITIAL_MATCH_CAP)
  matchBits = new Int32Array(INITIAL_MATCH_CAP)
  posTermCount = new Int32Array(INITIAL_MATCH_CAP)
  posTermMask = new Int32Array(INITIAL_MATCH_CAP)

  specCap = 0
  specScores = new Float64Array(0)
  posFirstSpec = new Int32Array(0)
  posLastSpec = new Int32Array(0)
  posHitHead = new Int32Array(0)
  specTouchedPos = new Int32Array(0)

  hitCap = 0
  hitUsed = 0
  hitSpec = new Int32Array(0)
  hitTerm = new Int32Array(0)
  hitField = new Int32Array(0)
  hitNext = new Int32Array(0)

  constructor(docCap: number) {
    this.stamp = new Int32Array(docCap)
    this.docToPos = new Int32Array(docCap)
  }
}

let sharedScratch: FlatScratch | null = null
let sharedScratchInUse = false

function acquireScratch(nextId: number): {
  scratch: FlatScratch
  isShared: boolean
  useArrayLookup: boolean
} {
  if (!sharedScratchInUse && nextId <= MAX_SCRATCH_DOCS) {
    if (sharedScratch === null || sharedScratch.stamp.length < nextId) {
      sharedScratch = new FlatScratch(Math.max(nextId, 1024))
    }
    sharedScratchInUse = true
    return { scratch: sharedScratch, isShared: true, useArrayLookup: true }
  }
  return {
    scratch: new FlatScratch(0),
    isShared: false,
    useArrayLookup: false,
  }
}

function releaseScratch(scratch: FlatScratch, isShared: boolean): void {
  if (!isShared) return
  sharedScratchInUse = false
  // Retain `matchedDocs` up to MAX_SCRATCH_DOCS (<= 512 KiB) alongside `stamp`/`docToPos`
  // so repeated large `matchIds` queries avoid reallocating, while releasing core scoring
  // buffers above RETAINED_MATCH_CAP and extra spec/hit-head buffers above RETAINED_SPEC_CAP.
  if (
    scratch.matchCap > RETAINED_MATCH_CAP ||
    scratch.matchedDocs.length > MAX_SCRATCH_DOCS
  ) {
    scratch.matchCap = 0
    if (scratch.matchedDocs.length > MAX_SCRATCH_DOCS) {
      scratch.matchedDocs = new Int32Array(0)
    }
    scratch.scores = new Float64Array(0)
    scratch.matchBits = new Int32Array(0)
    scratch.posTermCount = new Int32Array(0)
    scratch.posTermMask = new Int32Array(0)
  }
  if (scratch.specCap > RETAINED_SPEC_CAP) {
    scratch.specCap = 0
    scratch.specScores = new Float64Array(0)
    scratch.posFirstSpec = new Int32Array(0)
    scratch.posLastSpec = new Int32Array(0)
    scratch.posHitHead = new Int32Array(0)
    scratch.specTouchedPos = new Int32Array(0)
  }
  if (scratch.hitCap > RETAINED_HIT_CAP) {
    scratch.hitCap = 0
    scratch.hitSpec = new Int32Array(0)
    scratch.hitTerm = new Int32Array(0)
    scratch.hitField = new Int32Array(0)
    scratch.hitNext = new Int32Array(0)
  }
}

function growMatchedDocs(s: FlatScratch, minCap: number): void {
  let cap = s.matchedDocs.length || INITIAL_MATCH_CAP
  while (cap < minCap) cap *= 2
  const next = new Int32Array(cap)
  next.set(s.matchedDocs)
  s.matchedDocs = next
}

function nextMatchCap(cur: number, minCap: number, maxDocs: number): number {
  const target = maxDocs > 0 && minCap > maxDocs ? maxDocs : minCap
  let cap = cur || INITIAL_MATCH_CAP
  while (cap < target) cap *= 2
  return maxDocs > 0 && cap > maxDocs ? maxDocs : cap
}

function growI32(old: Int32Array, cap: number) {
  const next = new Int32Array(cap)
  if (old.length > 0) next.set(old)
  return next
}

function growF64(old: Float64Array, cap: number) {
  const next = new Float64Array(cap)
  if (old.length > 0) next.set(old)
  return next
}

function growCoreMatchArrays(
  s: FlatScratch,
  minCap: number,
  maxDocs: number,
): void {
  const cap = nextMatchCap(s.matchCap, minCap, maxDocs)
  if (cap <= s.matchCap) return
  s.matchCap = cap
  if (s.matchedDocs.length < cap) {
    s.matchedDocs = growI32(s.matchedDocs, cap)
  }
  s.scores = growF64(s.scores, cap)
  s.matchBits = growI32(s.matchBits, cap)
  s.posTermCount = growI32(s.posTermCount, cap)
  s.posTermMask = growI32(s.posTermMask, cap)
}

function growMatchArrays(
  s: FlatScratch,
  minCap: number,
  maxDocs: number,
): void {
  growCoreMatchArrays(s, minCap, maxDocs)
  const cap = nextMatchCap(s.specCap, minCap, maxDocs)
  if (cap <= s.specCap) return
  s.specCap = cap
  s.posHitHead = growI32(s.posHitHead, cap)
  s.specScores = growF64(s.specScores, cap)
  s.posFirstSpec = growI32(s.posFirstSpec, cap)
  s.posLastSpec = growI32(s.posLastSpec, cap)
  s.specTouchedPos = growI32(s.specTouchedPos, cap)
}

function ensureHitPool(s: FlatScratch, minCap: number): void {
  if (s.hitCap >= minCap) return
  let cap = s.hitCap || 1024
  while (cap < minCap) cap *= 2
  s.hitCap = cap
  const nextSpec = new Int32Array(cap)
  nextSpec.set(s.hitSpec)
  s.hitSpec = nextSpec
  const nextTerm = new Int32Array(cap)
  nextTerm.set(s.hitTerm)
  s.hitTerm = nextTerm
  const nextField = new Int32Array(cap)
  nextField.set(s.hitField)
  s.hitField = nextField
  const nextNext = new Int32Array(cap)
  nextNext.set(s.hitNext)
  s.hitNext = nextNext
}

function appendHit(
  s: FlatScratch,
  pos: number,
  specIdx: number,
  termIdx: number,
  fieldIdx: number,
): void {
  const idx = s.hitUsed++
  if (idx >= s.hitCap) ensureHitPool(s, idx + 1)
  s.hitSpec[idx] = specIdx
  s.hitTerm[idx] = termIdx
  s.hitField[idx] = fieldIdx
  s.hitNext[idx] = s.posHitHead[pos]
  s.posHitHead[pos] = idx
}

function reserveGens(s: FlatScratch, count: number): number {
  const start = s.gen + 1
  if (start + count >= 0x7ffffff0) {
    s.stamp.fill(0)
    s.gen = count
    return 1
  }
  s.gen += count
  return start | 0
}

export interface FlatSearchContext {
  readonly nextId: number
  readonly documentCount: number
  readonly fieldCount: number
  readonly fieldIds: { [field: string]: number }
  readonly fieldLengthMatrix: FieldLengthArray
  readonly avgFieldLength: Float32Array
  readonly postings: FrozenPostingsLayout
  readonly index: FrozenTermIndex
  readonly storedFields: StoredFieldsLayout
  readonly getExternalId: (docId: number) => unknown
  readonly queryParams: QueryEngineParams
}

function findPostingSlice(
  postings: FrozenPostingsLayout,
  ti: number,
  fid: number,
): number {
  if (postings.layout === 'dense') {
    const slot = ti * postings.fieldCount + fid
    return postings.denseLengths[slot] > 0 ? slot : -1
  }
  const start = postings.sparseTermStarts[ti]
  const end = postings.sparseTermStarts[ti + 1]
  const fids = postings.sparseFieldIds
  for (let s = start; s < end; s++) {
    const sf = fids[s]
    if (sf === fid) return s
    if (sf > fid) return -1
  }
  return -1
}

function defineOwnField(target: MatchInfo, key: string, value: string[]): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

interface ActiveFields {
  names: string[]
  ids: Int32Array
  boosts: Float64Array
  bOverAvg: Float64Array
}

function resolveActiveFields(
  fieldNames: readonly string[],
  fieldBoostMap: { [field: string]: number },
  ctx: FlatSearchContext,
): ActiveFields {
  const names: string[] = []
  const rawIds: number[] = []
  const rawBoosts: number[] = []
  for (let i = 0; i < fieldNames.length; i++) {
    const name = fieldNames[i]
    if (!Object.hasOwn(ctx.fieldIds, name)) continue
    const fid = ctx.fieldIds[name]
    if (typeof fid !== 'number' || fid < 0 || fid >= ctx.fieldCount) continue
    names.push(name)
    rawIds.push(fid)
    rawBoosts.push(fieldBoostMap[name])
  }
  const count = names.length
  const ids = new Int32Array(count)
  const boosts = new Float64Array(count)
  const bOverAvg = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    ids[i] = rawIds[i]
    boosts[i] = rawBoosts[i]
  }
  return { names, ids, boosts, bOverAvg }
}

function fillBOverAvg(
  fields: ActiveFields,
  avgFieldLength: Float32Array,
  b: number,
): void {
  const { ids, bOverAvg } = fields
  for (let i = 0; i < ids.length; i++) {
    bOverAvg[i] = b / avgFieldLength[ids[i]]
  }
}

function termHasPostingInFields(
  postings: FrozenPostingsLayout,
  ti: number,
  fields: ActiveFields,
): boolean {
  const ids = fields.ids
  for (let f = 0; f < ids.length; f++) {
    if (findPostingSlice(postings, ti, ids[f]) >= 0) return true
  }
  return false
}

interface DerivedTerm {
  ti: number
  term: string
  weight: number
}

function hasTermGatedHit(
  ctx: FlatSearchContext,
  ti: number,
  fields: ActiveFields,
  stamp: Int32Array | null,
  gateGen: number,
  gateBits: DocIdBitSet | null,
): boolean {
  const { postings } = ctx
  const allDocIds = postings.allDocIds
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const numFields = fields.ids.length
  for (let f = 0; f < numFields; f++) {
    const slot = findPostingSlice(postings, ti, fields.ids[f])
    if (slot < 0) continue
    const off = offsetsArr[slot]
    const end = off + lengthsArr[slot]
    if (stamp !== null) {
      for (let i = off; i < end; i++) {
        if (stamp[allDocIds[i]] === gateGen) return true
      }
    } else if (gateBits !== null) {
      for (let i = off; i < end; i++) {
        if (gateBits.has(allDocIds[i])) return true
      }
    }
  }
  return false
}

function collectSpecDerivedTerms(
  ctx: FlatSearchContext,
  term: string,
  prefix: boolean,
  maxDist: number,
  prefixWeight: number,
  fuzzyWeight: number,
  needTermStr: boolean,
  out: DerivedTerm[],
  fields?: ActiveFields,
  gateStamp?: Int32Array | null,
  gateGen = 0,
  gateSet?: DocIdBitSet | null,
): void {
  const gated =
    fields !== undefined &&
    ((gateStamp != null && gateGen !== 0) || gateSet != null)
  const exactTi = ctx.index.get(term)
  if (exactTi !== undefined) {
    if (
      !gated ||
      hasTermGatedHit(
        ctx,
        exactTi,
        fields!,
        gateStamp ?? null,
        gateGen,
        gateSet ?? null,
      )
    ) {
      out.push({ ti: exactTi, term, weight: 1 })
    }
  }
  const seenPrefix = prefix && maxDist > 0 ? new Set<number>() : null
  if (prefix) {
    ctx.index.visitPrefixRefs(
      term,
      (ti: number, length: number, cursor: PackedTermCursor) => {
        const dist = length - term.length
        if (!dist) return
        seenPrefix?.add(ti)
        if (
          gated &&
          !hasTermGatedHit(
            ctx,
            ti,
            fields!,
            gateStamp ?? null,
            gateGen,
            gateSet ?? null,
          )
        ) {
          return
        }
        out.push({
          ti,
          term: needTermStr ? cursor.term() : '',
          weight: (prefixWeight * length) / (length + 0.3 * dist),
        })
      },
    )
  }
  if (maxDist > 0) {
    ctx.index.visitFuzzyRefs(
      term,
      maxDist,
      (ti: number, length: number, dist: number, cursor: PackedTermCursor) => {
        if (!dist || seenPrefix?.has(ti)) return
        if (
          gated &&
          !hasTermGatedHit(
            ctx,
            ti,
            fields!,
            gateStamp ?? null,
            gateGen,
            gateSet ?? null,
          )
        ) {
          return
        }
        out.push({
          ti,
          term: needTermStr ? cursor.term() : '',
          weight: (fuzzyWeight * length) / (length + dist),
        })
      },
    )
  }
}

function markSpecGateArray(
  ctx: FlatSearchContext,
  derived: readonly DerivedTerm[],
  startIdx: number,
  endIdx: number,
  fields: ActiveFields,
  stamp: Int32Array,
  prevGen: number,
  nextGen: number,
  isFirst: boolean,
): boolean {
  const { postings } = ctx
  const allDocIds = postings.allDocIds
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const numFields = fields.ids.length
  let any = false
  for (let d = startIdx; d < endIdx; d++) {
    const ti = derived[d].ti
    for (let f = 0; f < numFields; f++) {
      const slot = findPostingSlice(postings, ti, fields.ids[f])
      if (slot < 0) continue
      const off = offsetsArr[slot]
      const end = off + lengthsArr[slot]
      if (isFirst) {
        if (end > off) any = true
        for (let i = off; i < end; i++) {
          stamp[allDocIds[i]] = nextGen
        }
      } else {
        for (let i = off; i < end; i++) {
          const docId = allDocIds[i]
          if (stamp[docId] === prevGen) {
            stamp[docId] = nextGen
            any = true
          }
        }
      }
    }
  }
  return any
}

// Concrete array parameters let Bun AOT guard the compact layout once per
// posting list. Other widths use the strided loops below.
function scoreCompactExact(
  allDocIds: Uint16Array,
  allFreqs: Uint8Array,
  fieldLengthMatrix: Uint8Array,
  scratch: FlatScratch,
  off: number,
  end: number,
  factor: number,
  idf: number,
  k: number,
  dParam: number,
  k1: number,
  oneMinusB: number,
  fBOverAvg: number,
  mBit: number,
): number {
  const { matchedDocs, scores, matchBits } = scratch
  let matchedCount = 0
  for (let i = off; i < end; i++) {
    const docId = allDocIds[i] | 0
    const tf = allFreqs[i] | 0
    const fl = fieldLengthMatrix[docId] >>> 0
    const pos = matchedCount++
    matchedDocs[pos] = docId
    scores[pos] =
      factor *
      (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
    matchBits[pos] = mBit
  }

  return matchedCount
}

function scoreCompactOr(
  allDocIds: Uint16Array,
  allFreqs: Uint8Array,
  fieldLengthMatrix: Uint8Array,
  scratch: FlatScratch,
  off: number,
  end: number,
  factor: number,
  idf: number,
  k: number,
  dParam: number,
  k1: number,
  oneMinusB: number,
  fBOverAvg: number,
  mBit: number,
  scoreGen: number,
  twoTerms: boolean,
  matchedCount: number,
): number {
  const { matchedDocs, scores, matchBits, stamp, docToPos, posTermCount } =
    scratch
  if (matchedCount === 0) {
    for (let i = off; i < end; i++) {
      const docId = allDocIds[i] | 0
      const tf = allFreqs[i] | 0
      const fl = fieldLengthMatrix[docId] >>> 0
      const pos = matchedCount++
      stamp[docId] = scoreGen
      docToPos[docId] = pos
      matchedDocs[pos] = docId
      scores[pos] =
        factor *
        (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
      if (!twoTerms) posTermCount[pos] = 1
      matchBits[pos] = mBit
    }
  } else {
    for (let i = off; i < end; i++) {
      const docId = allDocIds[i] | 0
      const tf = allFreqs[i] | 0
      const fl = fieldLengthMatrix[docId] >>> 0
      const weighted =
        factor *
        (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
      if (stamp[docId] === scoreGen) {
        const pos = docToPos[docId]
        scores[pos] += weighted
        if (twoTerms) scores[pos] *= 2
        else posTermCount[pos]++
        matchBits[pos] |= mBit
      } else {
        const pos = matchedCount++
        stamp[docId] = scoreGen
        docToPos[docId] = pos
        matchedDocs[pos] = docId
        scores[pos] = weighted
        if (!twoTerms) posTermCount[pos] = 1
        matchBits[pos] = mBit
      }
    }
  }

  return matchedCount
}

function scoreSingleExactTermFast(
  ctx: FlatSearchContext,
  scratch: FlatScratch,
  ti: number,
  termBoost: number,
  fields: ActiveFields,
  k: number,
  dParam: number,
  k1: number,
  oneMinusB: number,
  gen: number,
): number {
  const { postings, fieldLengthMatrix, fieldCount, documentCount, nextId } = ctx
  const allDocIds = postings.allDocIds
  const allFreqs = postings.allFreqs
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const numFields = fields.ids.length
  const stamp = scratch.stamp
  const docToPos = scratch.docToPos
  let matchedCount = 0
  let firstPopulated = true

  for (let f = 0; f < numFields; f++) {
    const fid = fields.ids[f]
    const slot = findPostingSlice(postings, ti, fid)
    if (slot < 0) continue
    const off = offsetsArr[slot]
    const len = lengthsArr[slot]
    const end = off + len
    const needed = matchedCount + len
    if (needed > scratch.matchCap && scratch.matchCap < nextId) {
      growCoreMatchArrays(scratch, needed, nextId)
    }
    const scores = scratch.scores
    const matchedDocs = scratch.matchedDocs
    const matchBits = scratch.matchBits
    const idf = bm25Idf(len, documentCount)
    const factor = termBoost * fields.boosts[f]
    const fBOverAvg = fields.bOverAvg[f]
    const mBit = 1 << f

    if (numFields === 1) {
      // Single-field exact search: each doc appears once and nothing reads `stamp` or `docToPos` afterwards.
      if (
        fieldCount === 1 &&
        allDocIds instanceof Uint16Array &&
        allFreqs instanceof Uint8Array &&
        fieldLengthMatrix instanceof Uint8Array
      ) {
        matchedCount = scoreCompactExact(
          allDocIds,
          allFreqs,
          fieldLengthMatrix,
          scratch,
          off,
          end,
          factor,
          idf,
          k,
          dParam,
          k1,
          oneMinusB,
          fBOverAvg,
          mBit,
        )
      } else {
        for (let i = off; i < end; i++) {
          const docId = allDocIds[i] | 0
          const tf = allFreqs[i] | 0
          const fl = fieldLengthMatrix[docId * fieldCount + fid] >>> 0
          const pos = matchedCount++
          matchedDocs[pos] = docId
          scores[pos] =
            factor *
            (idf *
              (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
          matchBits[pos] = mBit
        }
      }
    } else if (firstPopulated) {
      firstPopulated = false
      for (let i = off; i < end; i++) {
        const docId = allDocIds[i] | 0
        const tf = allFreqs[i] | 0
        const fl = fieldLengthMatrix[docId * fieldCount + fid] >>> 0
        const pos = matchedCount++
        stamp[docId] = gen
        docToPos[docId] = pos
        matchedDocs[pos] = docId
        scores[pos] =
          factor *
          (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
        matchBits[pos] = mBit
      }
    } else {
      for (let i = off; i < end; i++) {
        const docId = allDocIds[i] | 0
        const tf = allFreqs[i] | 0
        const fl = fieldLengthMatrix[docId * fieldCount + fid] >>> 0
        const s =
          factor *
          (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
        if (stamp[docId] === gen) {
          const pos = docToPos[docId]
          scores[pos] += s
          matchBits[pos] |= mBit
        } else {
          const pos = matchedCount++
          stamp[docId] = gen
          docToPos[docId] = pos
          matchedDocs[pos] = docId
          scores[pos] = s
          matchBits[pos] = mBit
        }
      }
    }
  }
  return matchedCount
}

/**
 * Direct-to-`scores` fast path for single-field multi-term OR queries where every spec has
 * at most one derived term (all exact, distinct specs, bitmask match, no `boostDocument`).
 * Because each doc is visited at most once per spec, adding directly into `scores[pos]`
 * preserves IEEE-754 per-spec addition order while avoiding `specScores`, `specTouchedPos`,
 * and the per-spec flush pass.
 */
function scoreDirectOrSingleField(
  ctx: FlatSearchContext,
  scratch: FlatScratch,
  scoreSpecsCount: number,
  specDerivedStart: Int32Array,
  derivedTerms: readonly DerivedTerm[],
  specs: readonly { termBoost: number }[],
  fields: ActiveFields,
  k: number,
  dParam: number,
  k1: number,
  oneMinusB: number,
  scoreGen: number,
): number {
  const { postings, fieldLengthMatrix, fieldCount, documentCount, nextId } = ctx
  const allDocIds = postings.allDocIds
  const allFreqs = postings.allFreqs
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const fid = fields.ids[0]
  const fBoost = fields.boosts[0]
  const fBOverAvg = fields.bOverAvg[0]
  const stamp = scratch.stamp
  const docToPos = scratch.docToPos
  // Specs are distinct here. With two terms an overlap fixes the final
  // multiplier, so we can apply it immediately and skip the count pass.
  const twoTerms = scoreSpecsCount === 2
  let matchedCount = 0

  for (let s = 0; s < scoreSpecsCount; s++) {
    const dStart = specDerivedStart[s]
    if (dStart === specDerivedStart[s + 1]) continue
    const dt = derivedTerms[dStart]
    const slot = findPostingSlice(postings, dt.ti, fid)
    if (slot < 0) continue
    const off = offsetsArr[slot]
    const len = lengthsArr[slot]
    const end = off + len
    const needed = matchedCount + len
    if (needed > scratch.matchCap && scratch.matchCap < nextId) {
      growCoreMatchArrays(scratch, needed, nextId)
    }
    const matchedDocs = scratch.matchedDocs
    const scores = scratch.scores
    const matchBits = scratch.matchBits
    const posTermCount = scratch.posTermCount
    const idf = bm25Idf(len, documentCount)
    const factor = dt.weight * specs[s].termBoost * fBoost
    const mBit = 1 << s

    if (
      fieldCount === 1 &&
      allDocIds instanceof Uint16Array &&
      allFreqs instanceof Uint8Array &&
      fieldLengthMatrix instanceof Uint8Array
    ) {
      matchedCount = scoreCompactOr(
        allDocIds,
        allFreqs,
        fieldLengthMatrix,
        scratch,
        off,
        end,
        factor,
        idf,
        k,
        dParam,
        k1,
        oneMinusB,
        fBOverAvg,
        mBit,
        scoreGen,
        twoTerms,
        matchedCount,
      )
    } else if (matchedCount === 0) {
      for (let i = off; i < end; i++) {
        const docId = allDocIds[i] | 0
        const tf = allFreqs[i] | 0
        const fl = fieldLengthMatrix[docId * fieldCount + fid] >>> 0
        const pos = matchedCount++
        stamp[docId] = scoreGen
        docToPos[docId] = pos
        matchedDocs[pos] = docId
        scores[pos] =
          factor *
          (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
        if (!twoTerms) posTermCount[pos] = 1
        matchBits[pos] = mBit
      }
    } else {
      for (let i = off; i < end; i++) {
        const docId = allDocIds[i] | 0
        const tf = allFreqs[i] | 0
        const fl = fieldLengthMatrix[docId * fieldCount + fid] >>> 0
        const weighted =
          factor *
          (idf * (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
        if (stamp[docId] === scoreGen) {
          const pos = docToPos[docId]
          scores[pos] += weighted
          if (twoTerms) scores[pos] *= 2
          else posTermCount[pos]++
          matchBits[pos] |= mBit
        } else {
          const pos = matchedCount++
          stamp[docId] = scoreGen
          docToPos[docId] = pos
          matchedDocs[pos] = docId
          scores[pos] = weighted
          if (!twoTerms) posTermCount[pos] = 1
          matchBits[pos] = mBit
        }
      }
    }
  }
  return matchedCount
}

interface FlatScoreResult {
  matchedCount: number
  useBitMatch: boolean
  isMultiSpec: boolean
  specTerms: string[]
  uniqueSpecTerms: string[]
  useBitTermMask: boolean
  extraTermSets: Set<number>[] | null
  derivedTerms: DerivedTerm[]
  fields: ActiveFields
  filter: SearchOptions['filter']
}

function executeFlatStringQuery(
  ctx: FlatSearchContext,
  query: string,
  searchOptions: SearchOptions,
  scratch: FlatScratch,
  useArrayLookup: boolean,
  trackMatch: boolean,
): FlatScoreResult {
  const normalized = normalizeStringQuery(query, searchOptions, ctx.queryParams)
  const { specs, operator, fieldBoosts, fuzzyWeight, prefixWeight, options } =
    normalized
  const numSpecs = specs.length
  const fields = resolveActiveFields(fieldBoosts.names, fieldBoosts.boosts, ctx)
  const specTerms = new Array<string>(numSpecs)
  for (let s = 0; s < numSpecs; s++) specTerms[s] = specs[s].term

  const emptyRes = (): FlatScoreResult => ({
    matchedCount: 0,
    useBitMatch: true,
    isMultiSpec: false,
    specTerms,
    uniqueSpecTerms: [],
    useBitTermMask: true,
    extraTermSets: null,
    derivedTerms: [],
    fields,
    filter: options.filter,
  })

  if (numSpecs === 0) return emptyRes()
  assertCombinationOperator(operator)
  const op = operator.toLowerCase()
  const numFields = fields.ids.length
  if (numFields === 0) return emptyRes()

  const boostDocument = options.boostDocument || undefined
  const s0 = specs[0]
  const s0MaxDist = maxFuzzyDistance(s0, options.maxFuzzy)

  // Hottest path: single exact term, no boostDocument, array lookup, <= 31 fields
  if (
    numSpecs === 1 &&
    !s0.prefix &&
    s0MaxDist === 0 &&
    boostDocument === undefined &&
    useArrayLookup &&
    numFields <= 31
  ) {
    const ti = ctx.index.get(s0.term)
    if (ti === undefined || !termHasPostingInFields(ctx.postings, ti, fields)) {
      return emptyRes()
    }
    const { k, b, d: dParam } = options.bm25
    fillBOverAvg(fields, ctx.avgFieldLength, b)
    const gen = numFields > 1 ? reserveGens(scratch, 1) : 0
    const matchedCount = scoreSingleExactTermFast(
      ctx,
      scratch,
      ti,
      s0.termBoost,
      fields,
      k,
      dParam,
      k + 1,
      1 - b,
      gen,
    )
    return {
      matchedCount,
      useBitMatch: true,
      isMultiSpec: false,
      specTerms,
      uniqueSpecTerms: [s0.term],
      useBitTermMask: true,
      extraTermSets: null,
      derivedTerms: [],
      fields,
      filter: options.filter,
    }
  }

  // Pre-gate multi-term AND queries when bm25 is defined (including with boostDocument,
  // which is assumed pure per PARITY_CONTRACT.md).
  const preGateAnd = op === 'and' && numSpecs >= 2 && options.bm25 != null
  const andWithBoost = preGateAnd && boostDocument != null
  const isAndNotMulti = op === 'and_not' && numSpecs >= 2
  let gateGen = 0
  let scoreGen = 0
  let exclGen = 0
  let gateSet: DocIdBitSet | null = null

  if (preGateAnd) {
    const gateDerivedStart = new Int32Array(numSpecs + 1)
    const gateDerived: DerivedTerm[] = []
    for (let s = 0; s < numSpecs; s++) {
      gateDerivedStart[s] = gateDerived.length
      const sp = specs[s]
      collectSpecDerivedTerms(
        ctx,
        sp.term,
        sp.prefix,
        maxFuzzyDistance(sp, options.maxFuzzy),
        prefixWeight,
        fuzzyWeight,
        false,
        gateDerived,
      )
      if (gateDerived.length === gateDerivedStart[s]) return emptyRes()
    }
    gateDerivedStart[numSpecs] = gateDerived.length

    if (useArrayLookup) {
      const baseGen = reserveGens(scratch, numSpecs + 1)
      gateGen = baseGen + numSpecs - 1
      scoreGen = baseGen + numSpecs
      if (
        !markSpecGateArray(
          ctx,
          gateDerived,
          gateDerivedStart[0],
          gateDerivedStart[1],
          fields,
          scratch.stamp,
          0,
          baseGen,
          true,
        )
      ) {
        return emptyRes()
      }
      for (let s = 1; s < numSpecs; s++) {
        if (
          !markSpecGateArray(
            ctx,
            gateDerived,
            gateDerivedStart[s],
            gateDerivedStart[s + 1],
            fields,
            scratch.stamp,
            baseGen + s - 1,
            baseGen + s,
            false,
          )
        ) {
          return emptyRes()
        }
      }
    } else {
      gateSet = collectSpecBitSet(
        ctx,
        gateDerived,
        gateDerivedStart[0],
        gateDerivedStart[1],
        fields,
        undefined,
        null,
      )
      if (gateSet.size === 0) return emptyRes()
      for (let s = 1; s < numSpecs; s++) {
        const branch = collectSpecBitSet(
          ctx,
          gateDerived,
          gateDerivedStart[s],
          gateDerivedStart[s + 1],
          fields,
          undefined,
          gateSet,
        )
        gateSet.and(branch)
        if (gateSet.size === 0) return emptyRes()
      }
    }
  } else if (useArrayLookup) {
    if (isAndNotMulti) {
      scoreGen = reserveGens(scratch, 2)
      exclGen = scoreGen + 1
    } else {
      scoreGen = reserveGens(scratch, 1)
    }
  }

  // Collect derived terms for each spec (resolving cursor.term() only for terms that hit the gate!)
  const needTermStr = trackMatch || boostDocument != null
  const specDerivedStart = new Int32Array(numSpecs + 1)
  const derivedTerms: DerivedTerm[] = []
  for (let s = 0; s < numSpecs; s++) {
    specDerivedStart[s] = derivedTerms.length
    const sp = specs[s]
    const maxDist = maxFuzzyDistance(sp, options.maxFuzzy)
    collectSpecDerivedTerms(
      ctx,
      sp.term,
      sp.prefix,
      maxDist,
      prefixWeight,
      fuzzyWeight,
      needTermStr && (op !== 'and_not' || s === 0 || boostDocument != null),
      derivedTerms,
      preGateAnd ? fields : undefined,
      preGateAnd && useArrayLookup ? scratch.stamp : null,
      gateGen,
      gateSet,
    )
    if (op === 'and' && derivedTerms.length === specDerivedStart[s]) {
      if (s > 0 && options.bm25 == null) {
        for (let d = 0; d < specDerivedStart[1]; d++) {
          if (
            termHasPostingInFields(ctx.postings, derivedTerms[d].ti, fields)
          ) {
            if ((options.bm25 as unknown as { k: number }).k === undefined) {
              return emptyRes()
            }
          }
        }
      }
      return emptyRes()
    }
  }
  specDerivedStart[numSpecs] = derivedTerms.length
  const scoreSpecsCount = op === 'and_not' ? 1 : numSpecs
  const scoreDerivedEnd = specDerivedStart[scoreSpecsCount]
  if (scoreDerivedEnd === 0) return emptyRes()
  const postingCheckEnd = op === 'and' ? specDerivedStart[1] : scoreDerivedEnd
  let anyPosting = false
  for (let d = 0; d < postingCheckEnd; d++) {
    if (termHasPostingInFields(ctx.postings, derivedTerms[d].ti, fields)) {
      anyPosting = true
      break
    }
  }
  if (!anyPosting) return emptyRes()

  const { k, b, d: dParam } = options.bm25
  const k1 = k + 1
  const oneMinusB = 1 - b
  fillBOverAvg(fields, ctx.avgFieldLength, b)

  // Deduplicate query term indices for quality multiplier (unique queryTerms.length)
  const uniqueTermIdx = new Int32Array(numSpecs)
  const uniqueSpecTerms: string[] = []
  const seenSpecTerm = new Map<string, number>()
  for (let s = 0; s < numSpecs; s++) {
    const term = specTerms[s]
    const found = seenSpecTerm.get(term)
    if (found !== undefined) {
      uniqueTermIdx[s] = found
    } else {
      const idx = uniqueSpecTerms.length
      seenSpecTerm.set(term, idx)
      uniqueTermIdx[s] = idx
      uniqueSpecTerms.push(term)
    }
  }
  const uniqueTermCount = uniqueSpecTerms.length
  // Bitmask iteration yields unique-index order, which equals first-match order iff all
  // scored query terms are distinct; when a term repeats, use insertion-ordered Sets.
  const useBitTermMask =
    uniqueTermCount <= 31 && uniqueTermCount === scoreSpecsCount
  const extraTermSets: Set<number>[] | null = useBitTermMask ? null : []

  const { postings, fieldLengthMatrix, fieldCount, documentCount } = ctx
  const allDocIds = postings.allDocIds
  const allFreqs = postings.allFreqs
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const stamp = scratch.stamp
  const docToPos = scratch.docToPos
  const docToPosMap = useArrayLookup ? null : new Map<number, number>()
  const isMultiSpec = scoreSpecsCount > 1
  const hasStoredFields = ctx.storedFields.kind !== 'none'
  let allExact = true
  for (let s = 0; s < scoreSpecsCount; s++) {
    const sp = specs[s]
    if (sp.prefix || maxFuzzyDistance(sp, options.maxFuzzy) > 0) {
      allExact = false
      break
    }
  }
  const useBitMatch =
    allExact &&
    uniqueTermCount === scoreSpecsCount &&
    scoreSpecsCount * numFields <= 31
  const needHitPool = trackMatch && !useBitMatch

  if (needHitPool) {
    scratch.hitUsed = 0
    ensureHitPool(scratch, 1024)
  }

  let useDirectOr =
    isMultiSpec &&
    op === 'or' &&
    useArrayLookup &&
    boostDocument == null &&
    !preGateAnd &&
    useBitTermMask &&
    useBitMatch &&
    !needHitPool &&
    numFields === 1
  if (useDirectOr) {
    for (let s = 0; s < scoreSpecsCount; s++) {
      if (specDerivedStart[s + 1] - specDerivedStart[s] > 1) {
        useDirectOr = false
        break
      }
    }
  }

  const needsPreallocation = useDirectOr
    ? scratch.matchCap < documentCount
    : scratch.matchCap < documentCount || scratch.specCap < documentCount

  if (
    needsPreallocation &&
    !preGateAnd &&
    boostDocument == null &&
    documentCount > 0 &&
    scoreDerivedEnd <= 16
  ) {
    let maxPostingLen = 0
    for (let d = 0; d < scoreDerivedEnd; d++) {
      const ti = derivedTerms[d].ti
      for (let f = 0; f < numFields; f++) {
        const slot = findPostingSlice(postings, ti, fields.ids[f])
        if (slot >= 0) {
          const len = lengthsArr[slot]
          if (len > maxPostingLen) maxPostingLen = len
        }
      }
    }
    if (useDirectOr) {
      if (maxPostingLen > scratch.matchCap && scratch.matchCap < ctx.nextId) {
        growCoreMatchArrays(scratch, maxPostingLen, ctx.nextId)
      }
    } else if (
      maxPostingLen > scratch.matchCap ||
      maxPostingLen > scratch.specCap
    ) {
      growMatchArrays(scratch, maxPostingLen, ctx.nextId)
    }
  }

  let matchedCount = 0

  if (useDirectOr) {
    matchedCount = scoreDirectOrSingleField(
      ctx,
      scratch,
      scoreSpecsCount,
      specDerivedStart,
      derivedTerms,
      specs,
      fields,
      k,
      dParam,
      k1,
      oneMinusB,
      scoreGen,
    )
  } else {
    for (let s = 0; s < scoreSpecsCount; s++) {
      const dStart = specDerivedStart[s]
      const dEnd = specDerivedStart[s + 1]
      const termBoost = specs[s].termBoost
      const uTerm = uniqueTermIdx[s]
      const uBit = useBitTermMask ? 1 << uTerm : 0
      const specBitShift = s * numFields
      let specTouchedCount = 0

      for (let d = dStart; d < dEnd; d++) {
        const dt = derivedTerms[d]
        const ti = dt.ti
        const baseWeight = dt.weight * termBoost
        for (let f = 0; f < numFields; f++) {
          const fid = fields.ids[f]
          const slot = findPostingSlice(postings, ti, fid)
          if (slot < 0) continue
          const off = offsetsArr[slot]
          const len = lengthsArr[slot]
          const end = off + len
          const needed =
            ctx.nextId > 0 && matchedCount + len > ctx.nextId
              ? ctx.nextId
              : matchedCount + len
          if (needed > scratch.matchCap || needed > scratch.specCap) {
            growMatchArrays(scratch, needed, ctx.nextId)
          }
          if (needHitPool && scratch.hitUsed + len > scratch.hitCap) {
            ensureHitPool(scratch, scratch.hitUsed + len)
          }
          const matchedDocs = scratch.matchedDocs
          const scores = scratch.scores
          const matchBits = scratch.matchBits
          const specScores = scratch.specScores
          const posFirstSpec = scratch.posFirstSpec
          const posLastSpec = scratch.posLastSpec
          const posTermCount = scratch.posTermCount
          const posTermMask = scratch.posTermMask
          const posHitHead = scratch.posHitHead
          const specTouchedPos = scratch.specTouchedPos
          const hitSpec = scratch.hitSpec
          const hitTerm = scratch.hitTerm
          const hitField = scratch.hitField
          const hitNext = scratch.hitNext
          const idf = bm25Idf(len, documentCount)
          const factor = baseWeight * fields.boosts[f]
          const fBOverAvg = fields.bOverAvg[f]
          const mBit = useBitMatch ? 1 << (specBitShift + f) : 0

          if (useArrayLookup && boostDocument == null) {
            if (!isMultiSpec) {
              if (needHitPool) {
                let hitUsed = scratch.hitUsed
                for (let i = off; i < end; i++) {
                  const docId = allDocIds[i]
                  const tf = allFreqs[i]
                  const fl = fieldLengthMatrix[docId * fieldCount + fid]
                  const weighted =
                    factor *
                    (idf *
                      (dParam +
                        (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
                  let pos: number
                  if (stamp[docId] === scoreGen) {
                    pos = docToPos[docId]
                    scores[pos] += weighted
                  } else {
                    pos = matchedCount++
                    stamp[docId] = scoreGen
                    docToPos[docId] = pos
                    matchedDocs[pos] = docId
                    scores[pos] = weighted
                    posHitHead[pos] = -1
                  }
                  const hIdx = hitUsed++
                  hitSpec[hIdx] = 0
                  hitTerm[hIdx] = d
                  hitField[hIdx] = f
                  hitNext[hIdx] = posHitHead[pos]
                  posHitHead[pos] = hIdx
                }
                scratch.hitUsed = hitUsed
              } else {
                for (let i = off; i < end; i++) {
                  const docId = allDocIds[i]
                  const tf = allFreqs[i]
                  const fl = fieldLengthMatrix[docId * fieldCount + fid]
                  const weighted =
                    factor *
                    (idf *
                      (dParam +
                        (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
                  if (stamp[docId] === scoreGen) {
                    const pos = docToPos[docId]
                    scores[pos] += weighted
                    if (useBitMatch) matchBits[pos] |= mBit
                  } else {
                    const pos = matchedCount++
                    stamp[docId] = scoreGen
                    docToPos[docId] = pos
                    matchedDocs[pos] = docId
                    scores[pos] = weighted
                    if (useBitMatch) matchBits[pos] = mBit
                  }
                }
              }
            } else {
              let hitUsed = scratch.hitUsed
              for (let i = off; i < end; i++) {
                const docId = allDocIds[i]
                const st = stamp[docId]
                if (preGateAnd && st !== gateGen && st !== scoreGen) continue
                const tf = allFreqs[i]
                const fl = fieldLengthMatrix[docId * fieldCount + fid]
                const weighted =
                  factor *
                  (idf *
                    (dParam +
                      (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))
                let pos: number
                if (st === scoreGen) {
                  pos = docToPos[docId]
                  if (posLastSpec[pos] === s) {
                    specScores[pos] += weighted
                  } else {
                    specScores[pos] = weighted
                    posLastSpec[pos] = s
                    if (useBitTermMask) {
                      if ((posTermMask[pos] & uBit) === 0) {
                        posTermMask[pos] |= uBit
                        posTermCount[pos]++
                      }
                    } else {
                      const set = extraTermSets![pos]
                      if (!set.has(uTerm)) {
                        set.add(uTerm)
                        posTermCount[pos]++
                      }
                    }
                    specTouchedPos[specTouchedCount++] = pos
                  }
                  if (useBitMatch) matchBits[pos] |= mBit
                } else {
                  pos = matchedCount++
                  stamp[docId] = scoreGen
                  docToPos[docId] = pos
                  matchedDocs[pos] = docId
                  specScores[pos] = weighted
                  posFirstSpec[pos] = s
                  posLastSpec[pos] = s
                  posTermCount[pos] = 1
                  if (useBitTermMask) {
                    posTermMask[pos] = uBit
                  } else {
                    const set = new Set<number>()
                    set.add(uTerm)
                    extraTermSets![pos] = set
                  }
                  specTouchedPos[specTouchedCount++] = pos
                  if (useBitMatch) matchBits[pos] = mBit
                  else posHitHead[pos] = -1
                }
                if (needHitPool) {
                  const hIdx = hitUsed++
                  hitSpec[hIdx] = s
                  hitTerm[hIdx] = d
                  hitField[hIdx] = f
                  hitNext[hIdx] = posHitHead[pos]
                  posHitHead[pos] = hIdx
                }
              }
              if (needHitPool) scratch.hitUsed = hitUsed
            }
            continue
          }

          for (let i = off; i < end; i++) {
            const docId = allDocIds[i]
            if (preGateAnd) {
              if (useArrayLookup) {
                const st = stamp[docId]
                if (st !== gateGen && st !== scoreGen) continue
              } else if (!gateSet!.has(docId)) {
                continue
              }
            }

            let pos: number
            let isNew: boolean
            if (useArrayLookup) {
              if (stamp[docId] === scoreGen) {
                pos = docToPos[docId]
                isNew = false
              } else {
                if (andWithBoost && s > 0) continue
                pos = matchedCount
                isNew = true
              }
            } else {
              const existing = docToPosMap!.get(docId)
              if (existing !== undefined) {
                pos = existing
                isNew = false
              } else {
                if (andWithBoost && s > 0) continue
                pos = matchedCount
                isNew = true
              }
            }

            if (andWithBoost && !isNew) {
              const ls = posLastSpec[pos]
              if (ls !== s - 1 && ls !== s) continue
            }

            let docBoost = 1
            if (boostDocument != null) {
              docBoost = boostDocument(
                ctx.getExternalId(docId),
                dt.term,
                hasStoredFields
                  ? readStoredFields(ctx.storedFields, docId)
                  : undefined,
              )
              if (!docBoost) continue
            }

            const tf = allFreqs[i]
            const fl = fieldLengthMatrix[docId * fieldCount + fid]
            const weighted =
              factor *
              docBoost *
              (idf *
                (dParam + (tf * k1) / (tf + k * (oneMinusB + fBOverAvg * fl))))

            if (isNew) {
              matchedCount++
              if (useArrayLookup) {
                stamp[docId] = scoreGen
                docToPos[docId] = pos
              } else {
                docToPosMap!.set(docId, pos)
              }
              matchedDocs[pos] = docId
              if (useBitMatch) matchBits[pos] = mBit
              else posHitHead[pos] = -1
              if (isMultiSpec) {
                specScores[pos] = weighted
                posFirstSpec[pos] = s
                posLastSpec[pos] = s
                posTermCount[pos] = 1
                if (useBitTermMask) {
                  posTermMask[pos] = uBit
                } else {
                  const set = new Set<number>()
                  set.add(uTerm)
                  extraTermSets![pos] = set
                }
                specTouchedPos[specTouchedCount++] = pos
              } else {
                scores[pos] = weighted
              }
            } else if (isMultiSpec) {
              if (posLastSpec[pos] === s) {
                specScores[pos] += weighted
              } else {
                specScores[pos] = weighted
                posLastSpec[pos] = s
                if (useBitTermMask) {
                  if ((posTermMask[pos] & uBit) === 0) {
                    posTermMask[pos] |= uBit
                    posTermCount[pos]++
                  }
                } else {
                  const set = extraTermSets![pos]
                  if (!set.has(uTerm)) {
                    set.add(uTerm)
                    posTermCount[pos]++
                  }
                }
                specTouchedPos[specTouchedCount++] = pos
              }
              if (useBitMatch) matchBits[pos] |= mBit
            } else {
              scores[pos] += weighted
              if (useBitMatch) matchBits[pos] |= mBit
            }

            if (needHitPool) {
              appendHit(scratch, pos, s, d, f)
            }
          }
        }
      }

      // Flush this spec's scores into `scores[pos]` (preserves -0 and IEEE-754 order)
      if (isMultiSpec) {
        if (andWithBoost && specTouchedCount === 0) return emptyRes()
        if (specTouchedCount > 0) {
          const scores = scratch.scores
          const specScores = scratch.specScores
          const posFirstSpec = scratch.posFirstSpec
          const specTouchedPos = scratch.specTouchedPos
          if (s === 0) {
            for (let i = 0; i < specTouchedCount; i++) {
              const p = specTouchedPos[i]
              scores[p] = specScores[p]
            }
          } else {
            for (let i = 0; i < specTouchedCount; i++) {
              const p = specTouchedPos[i]
              scores[p] =
                posFirstSpec[p] === s
                  ? specScores[p]
                  : scores[p] + specScores[p]
            }
          }
        }
      }
    }
  }

  // Drop pre-gated AND candidates eliminated by a falsy boostDocument on a later spec
  if (andWithBoost && matchedCount > 0) {
    const lastSpec = numSpecs - 1
    let write = 0
    for (let p = 0; p < matchedCount; p++) {
      if (scratch.posLastSpec[p] === lastSpec) {
        if (write !== p) {
          scratch.matchedDocs[write] = scratch.matchedDocs[p]
          scratch.scores[write] = scratch.scores[p]
          scratch.posTermCount[write] = scratch.posTermCount[p]
          scratch.posTermMask[write] = scratch.posTermMask[p]
          scratch.matchBits[write] = scratch.matchBits[p]
          scratch.posHitHead[write] = scratch.posHitHead[p]
          if (extraTermSets !== null) extraTermSets[write] = extraTermSets[p]
        }
        write++
      }
    }
    matchedCount = write
  }

  // Apply AND_NOT exclusions from specs[1..numSpecs-1]
  if (isAndNotMulti && matchedCount > 0) {
    const exclSet = useArrayLookup ? null : new Set<number>()
    for (let s = 1; s < numSpecs; s++) {
      const dStart = specDerivedStart[s]
      const dEnd = specDerivedStart[s + 1]
      for (let d = dStart; d < dEnd; d++) {
        const dt = derivedTerms[d]
        const ti = dt.ti
        for (let f = 0; f < numFields; f++) {
          const slot = findPostingSlice(postings, ti, fields.ids[f])
          if (slot < 0) continue
          const off = offsetsArr[slot]
          const end = off + lengthsArr[slot]
          for (let i = off; i < end; i++) {
            const docId = allDocIds[i]
            if (useArrayLookup) {
              if (stamp[docId] !== scoreGen) continue
              if (boostDocument != null) {
                const db = boostDocument(
                  ctx.getExternalId(docId),
                  dt.term,
                  hasStoredFields
                    ? readStoredFields(ctx.storedFields, docId)
                    : undefined,
                )
                if (!db) continue
              }
              stamp[docId] = exclGen
            } else {
              if (!docToPosMap!.has(docId) || exclSet!.has(docId)) continue
              if (boostDocument != null) {
                const db = boostDocument(
                  ctx.getExternalId(docId),
                  dt.term,
                  hasStoredFields
                    ? readStoredFields(ctx.storedFields, docId)
                    : undefined,
                )
                if (!db) continue
              }
              exclSet!.add(docId)
            }
          }
        }
      }
    }
    let write = 0
    for (let p = 0; p < matchedCount; p++) {
      const docId = scratch.matchedDocs[p]
      const excluded = useArrayLookup
        ? stamp[docId] === exclGen
        : exclSet!.has(docId)
      if (!excluded) {
        if (write !== p) {
          scratch.matchedDocs[write] = docId
          scratch.scores[write] = scratch.scores[p]
          scratch.matchBits[write] = scratch.matchBits[p]
          if (needHitPool) scratch.posHitHead[write] = scratch.posHitHead[p]
        }
        write++
      }
    }
    matchedCount = write
  }

  // Apply multi-term quality multiplier: finalScore = score * (uniqueQueryTerms.length || 1)
  if (
    isMultiSpec &&
    matchedCount > 0 &&
    !(useDirectOr && scoreSpecsCount === 2)
  ) {
    const scores = scratch.scores
    const posTermCount = scratch.posTermCount
    for (let p = 0; p < matchedCount; p++) {
      const q = posTermCount[p]
      if (q > 1) scores[p] *= q
    }
  }

  return {
    matchedCount,
    useBitMatch,
    isMultiSpec,
    specTerms,
    uniqueSpecTerms,
    useBitTermMask,
    extraTermSets,
    derivedTerms,
    fields,
    filter: options.filter,
  }
}

function buildSingleBitMatch(
  bits: number,
  term: string,
  fNames: readonly string[],
): MatchInfo {
  const numFields = fNames.length
  let matchedFields: string[]
  if (numFields === 1) {
    matchedFields = (bits & 1) !== 0 ? [fNames[0]] : []
  } else {
    matchedFields = []
    for (let f = 0; f < numFields; f++) {
      if ((bits & (1 << f)) !== 0) matchedFields.push(fNames[f])
    }
  }
  const match: MatchInfo = {}
  if (term === '__proto__') defineOwnField(match, term, matchedFields)
  else match[term] = matchedFields
  return match
}

function buildMatchAndQueryTerms(
  scratch: FlatScratch,
  res: FlatScoreResult,
  pos: number,
  matchInfo: boolean,
): { queryTerms: string[]; match: MatchInfo | undefined } {
  if (res.useBitMatch) {
    const bits = scratch.matchBits[pos] | 0
    const fNames = res.fields.names
    const numFields = fNames.length
    if (!res.isMultiSpec) {
      const term = res.specTerms[0]
      return {
        queryTerms: [term],
        match: matchInfo ? buildSingleBitMatch(bits, term, fNames) : undefined,
      }
    }
    const queryTerms: string[] = []
    const match: MatchInfo | undefined = matchInfo ? {} : undefined
    const numSpecs = res.specTerms.length
    let hasMatchKey = false
    for (let s = 0; s < numSpecs; s++) {
      const shift = s * numFields
      const specMask = ((1 << numFields) - 1) << shift
      if ((bits & specMask) === 0) continue
      const term = res.specTerms[s]
      queryTerms.push(term)
      if (match === undefined) continue
      const matchedFields: string[] = []
      for (let f = 0; f < numFields; f++) {
        if ((bits & (1 << (shift + f))) !== 0) matchedFields.push(fNames[f])
      }
      if (term === '__proto__' && !hasMatchKey) {
        defineOwnField(match, term, matchedFields)
      } else {
        match[term] = matchedFields
      }
      hasMatchKey = true
    }
    return { queryTerms, match }
  }

  if (!matchInfo) {
    if (!res.isMultiSpec) {
      return { queryTerms: [res.specTerms[0]], match: undefined }
    }
    const queryTerms: string[] = []
    if (res.useBitTermMask) {
      const mask = scratch.posTermMask[pos]
      for (let u = 0; u < res.uniqueSpecTerms.length; u++) {
        if ((mask & (1 << u)) !== 0) queryTerms.push(res.uniqueSpecTerms[u])
      }
    } else {
      for (const u of res.extraTermSets![pos]) {
        queryTerms.push(res.uniqueSpecTerms[u])
      }
    }
    return { queryTerms, match: undefined }
  }

  // Reverse singly-linked hit list into forward insertion order
  const hitIdxList: number[] = []
  let cur = scratch.posHitHead[pos]
  while (cur >= 0) {
    hitIdxList.push(cur)
    cur = scratch.hitNext[cur]
  }

  const queryTerms: string[] = []
  const match: MatchInfo | undefined = matchInfo ? {} : undefined
  const termLastSpec =
    matchInfo && res.specTerms.length > 1 ? new Map<string, number>() : null
  const fNames = res.fields.names

  let hasMatchKey = false
  for (let i = hitIdxList.length - 1; i >= 0; i--) {
    const h = hitIdxList[i]
    const specIdx = scratch.hitSpec[h]
    const qTerm = res.specTerms[specIdx]
    if (!queryTerms.includes(qTerm)) queryTerms.push(qTerm)
    if (match === undefined) continue

    const dTerm = res.derivedTerms[scratch.hitTerm[h]].term
    const fieldName = fNames[scratch.hitField[h]]
    const prevSpec = termLastSpec?.get(dTerm)
    if (prevSpec !== undefined && prevSpec !== specIdx) {
      // Cross-spec Object.assign semantics: later spec replaces earlier field list
      termLastSpec!.set(dTerm, specIdx)
      match[dTerm] = [fieldName]
    } else if (Object.hasOwn(match, dTerm)) {
      match[dTerm].push(fieldName)
    } else {
      termLastSpec?.set(dTerm, specIdx)
      if (dTerm === '__proto__' && !hasMatchKey) {
        defineOwnField(match, dTerm, [fieldName])
      } else {
        match[dTerm] = [fieldName]
      }
      hasMatchKey = true
    }
  }

  return { queryTerms, match }
}

function materializeFlatPos(
  ctx: FlatSearchContext,
  scratch: FlatScratch,
  res: FlatScoreResult,
  pos: number,
  matchInfo: boolean,
): SearchResult {
  const docId = scratch.matchedDocs[pos] >>> 0
  let queryTerms: string[]
  let match: MatchInfo | undefined
  if (res.useBitMatch && !res.isMultiSpec) {
    const term = res.specTerms[0]
    queryTerms = [term]
    match = matchInfo
      ? buildSingleBitMatch(scratch.matchBits[pos] | 0, term, res.fields.names)
      : undefined
  } else {
    const built = buildMatchAndQueryTerms(scratch, res, pos, matchInfo)
    queryTerms = built.queryTerms
    match = built.match
  }
  const result = newSearchResult(
    ctx.getExternalId(docId),
    scratch.scores[pos],
    queryTerms,
    match,
    matchInfo,
  )
  assignStoredFields(ctx.storedFields, docId, result)
  return result
}

function sortedPositions(scores: Float64Array, count: number): Int32Array {
  const order = new Int32Array(count)
  for (let i = 0; i < count; i++) order[i] = i
  return sortRankIndices(scores, order, count)
}

function allEqualScores(scores: Float64Array, count: number): boolean {
  if (count <= 1) return true
  const first = scores[0]
  for (let i = 1; i < count; i++) {
    if (scores[i] !== first) return false
  }
  return true
}

export function flatSearch(
  ctx: FlatSearchContext,
  query: string,
  searchOptions: SearchOptions,
  limit: number | undefined,
  matchInfo: boolean,
): SearchResult[] {
  const { scratch, isShared, useArrayLookup } = acquireScratch(ctx.nextId)
  try {
    const res = executeFlatStringQuery(
      ctx,
      query,
      searchOptions,
      scratch,
      useArrayLookup,
      matchInfo,
    )
    const filter = res.filter
    const count = res.matchedCount
    if (count === 0) return []

    const scores = scratch.scores

    if (
      limit !== undefined &&
      limit < count &&
      !storedFieldsMayOverwriteScore(ctx.storedFields)
    ) {
      if (filter == null) {
        if (limit === 1) {
          let best = 0
          let bestScore = scores[0]
          for (let i = 1; i < count; i++) {
            const s = scores[i]
            if (s > bestScore) {
              best = i
              bestScore = s
            }
          }
          return [materializeFlatPos(ctx, scratch, res, best, matchInfo)]
        }
        const top = rankResultPrefix(scores, limit, count)
        const out = new Array<SearchResult>(limit)
        for (let i = 0; i < limit; i++) {
          out[i] = materializeFlatPos(ctx, scratch, res, top[i], matchInfo)
        }
        return out
      }

      if (allEqualScores(scores, count)) {
        const out: SearchResult[] = []
        for (let i = 0; i < count; i++) {
          const r = materializeFlatPos(ctx, scratch, res, i, matchInfo)
          if (filter(r)) {
            out.push(r)
            if (out.length === limit) break
          }
        }
        return out
      }

      const out: SearchResult[] = []
      for (const batch of rankedCandidateBatches(
        scores.subarray(0, count),
        limit,
      )) {
        for (let i = 0; i < batch.length; i++) {
          const r = materializeFlatPos(ctx, scratch, res, batch[i], matchInfo)
          if (filter(r)) {
            out.push(r)
            if (out.length === limit) return out
          }
        }
      }
      return out
    }

    if (filter == null) {
      if (storedFieldsMayOverwriteScore(ctx.storedFields)) {
        const out = new Array<SearchResult>(count)
        let hasFirstScore = false
        let firstScore = 0
        let equal = true
        for (let i = 0; i < count; i++) {
          const r = materializeFlatPos(ctx, scratch, res, i, matchInfo)
          if (!hasFirstScore) {
            firstScore = r.score
            hasFirstScore = true
          } else if (equal && r.score !== firstScore) equal = false
          out[i] = r
        }
        if (!equal && count > 1) out.sort(byScore)
        return limit !== undefined && limit < count ? out.slice(0, limit) : out
      }
      const equal = allEqualScores(scores, count)
      const order = equal ? null : sortedPositions(scores, count)
      const out = new Array<SearchResult>(count)
      for (let i = 0; i < count; i++) {
        const pos = order === null ? i : order[i]
        out[i] = materializeFlatPos(ctx, scratch, res, pos, matchInfo)
      }
      return out
    }

    const out: SearchResult[] = []
    let hasFirstScore = false
    let firstScore = 0
    let equal = true
    for (let i = 0; i < count; i++) {
      const r = materializeFlatPos(ctx, scratch, res, i, matchInfo)
      if (filter(r)) {
        if (!hasFirstScore) {
          firstScore = r.score
          hasFirstScore = true
        } else if (equal && r.score !== firstScore) equal = false
        out.push(r)
      }
    }
    if (!equal && out.length > 1) out.sort(byScore)
    return limit !== undefined && limit < out.length ? out.slice(0, limit) : out
  } finally {
    releaseScratch(scratch, isShared)
  }
}

export function flatSearchPage(
  ctx: FlatSearchContext,
  query: string,
  searchOptions: SearchOptions,
  offset: number,
  limit: number | undefined,
  matchInfo: boolean,
): SearchPage {
  const { scratch, isShared, useArrayLookup } = acquireScratch(ctx.nextId)
  try {
    const res = executeFlatStringQuery(
      ctx,
      query,
      searchOptions,
      scratch,
      useArrayLookup,
      matchInfo,
    )
    const filter = res.filter
    const count = res.matchedCount
    if (count === 0) return { results: [], total: 0 }

    if (filter != null) {
      const matches: SearchResult[] = []
      for (let i = 0; i < count; i++) {
        const r = materializeFlatPos(ctx, scratch, res, i, matchInfo)
        if (filter(r)) matches.push(r)
      }
      const total = matches.length
      if (offset >= total || limit === 0) return { results: [], total }
      const end = Math.min(total, offset + (limit ?? total))
      const matchScores = collectMatchScores(matches)
      const order = rankResultWindow(matchScores, offset, end, total)
      const results = new Array<SearchResult>(order.length)
      for (let i = 0; i < order.length; i++) results[i] = matches[order[i]]
      return { results, total }
    }

    if (offset >= count || limit === 0) return { results: [], total: count }
    const end = Math.min(count, offset + (limit ?? count))
    if (storedFieldsMayOverwriteScore(ctx.storedFields)) {
      const results = new Array<SearchResult>(count)
      let hasFirstScore = false
      let firstScore = 0
      let equal = true
      for (let i = 0; i < count; i++) {
        const r = materializeFlatPos(ctx, scratch, res, i, matchInfo)
        if (!hasFirstScore) {
          firstScore = r.score
          hasFirstScore = true
        } else if (equal && r.score !== firstScore) equal = false
        results[i] = r
      }
      if (!equal && count > 1) results.sort(byScore)
      return {
        results:
          offset === 0 && end >= count ? results : results.slice(offset, end),
        total: count,
      }
    }
    const scores = scratch.scores
    const order = rankResultWindow(scores, offset, end, count)
    const results = new Array<SearchResult>(order.length)
    for (let i = 0; i < order.length; i++) {
      results[i] = materializeFlatPos(ctx, scratch, res, order[i], matchInfo)
    }
    return { results, total: count }
  } finally {
    releaseScratch(scratch, isShared)
  }
}

export function flatAutoSuggest(
  ctx: FlatSearchContext,
  query: string,
  searchOptions: SearchOptions,
): Suggestion[] {
  const { scratch, isShared, useArrayLookup } = acquireScratch(ctx.nextId)
  try {
    const res = executeFlatStringQuery(
      ctx,
      query,
      searchOptions,
      scratch,
      useArrayLookup,
      true,
    )
    const count = res.matchedCount
    if (count === 0) return []

    const scores = scratch.scores
    const equal = allEqualScores(scores, count)
    const order = equal || count <= 1 ? null : sortedPositions(scores, count)

    const suggestions = new Map<
      string,
      { score: number; terms: string[]; count: number }
    >()

    if (res.useBitMatch && !res.isMultiSpec) {
      const term = res.specTerms[0]
      let sum = -0
      for (let i = 0; i < count; i++) {
        const pos = order === null ? i : order[i]
        sum += scores[pos]
      }
      return [{ suggestion: term, terms: [term], score: sum / count }]
    }

    const hitHead = scratch.posHitHead
    const hitTerm = scratch.hitTerm
    const hitNext = scratch.hitNext
    const derivedTerms = res.derivedTerms

    for (let i = 0; i < count; i++) {
      const pos = order === null ? i : order[i]
      const score = scores[pos]
      let phrase: string
      let terms: string[] | null = null

      if (!res.useBitMatch) {
        // Fast path: check if all hits for this doc belong to one derived term (zero object alloc)
        let cur = hitHead[pos]
        const firstTermIdx = hitTerm[cur]
        let singleTerm = true
        cur = hitNext[cur]
        while (cur >= 0) {
          if (hitTerm[cur] !== firstTermIdx) {
            singleTerm = false
            break
          }
          cur = hitNext[cur]
        }
        if (singleTerm) {
          phrase = derivedTerms[firstTermIdx].term
          const entry = suggestions.get(phrase)
          if (entry !== undefined) {
            entry.score += score
            entry.count += 1
            continue
          }
          suggestions.set(phrase, { score, terms: [phrase], count: 1 })
          continue
        }
      }

      const { match } = buildMatchAndQueryTerms(scratch, res, pos, true)
      terms = Object.keys(match!)
      phrase = terms.join(' ')
      const entry = suggestions.get(phrase)
      if (entry !== undefined) {
        entry.score += score
        entry.count += 1
      } else {
        suggestions.set(phrase, { score, terms, count: 1 })
      }
    }

    const out: Suggestion[] = []
    for (const [suggestion, { score, terms, count: n }] of suggestions) {
      out.push({ suggestion, terms, score: score / n })
    }
    out.sort(byScore)
    return out
  } finally {
    releaseScratch(scratch, isShared)
  }
}

function collectSpecBitSet(
  ctx: FlatSearchContext,
  derivedTerms: readonly DerivedTerm[],
  startIdx: number,
  endIdx: number,
  fields: ActiveFields,
  boostDocument:
    | ((
        id: unknown,
        term: string,
        storedFields?: Record<string, unknown>,
      ) => number)
    | undefined,
  allowed: DocIdBitSet | null,
): DocIdBitSet {
  const { postings } = ctx
  const allDocIds = postings.allDocIds
  const offsetsArr =
    postings.layout === 'dense' ? postings.denseOffsets : postings.sparseOffsets
  const lengthsArr =
    postings.layout === 'dense' ? postings.denseLengths : postings.sparseLengths
  const numFields = fields.ids.length
  const hasStoredFields = ctx.storedFields.kind !== 'none'
  const out = new DocIdBitSet(ctx.nextId)

  for (let d = startIdx; d < endIdx; d++) {
    const dt = derivedTerms[d]
    const ti = dt.ti
    for (let f = 0; f < numFields; f++) {
      const slot = findPostingSlice(postings, ti, fields.ids[f])
      if (slot < 0) continue
      const off = offsetsArr[slot]
      const end = off + lengthsArr[slot]
      if (boostDocument === undefined) {
        if (allowed === null) {
          for (let i = off; i < end; i++) out.add(allDocIds[i])
        } else {
          for (let i = off; i < end; i++) {
            const docId = allDocIds[i]
            if (allowed.has(docId)) out.add(docId)
          }
        }
      } else {
        for (let i = off; i < end; i++) {
          const docId = allDocIds[i]
          if (out.has(docId)) continue
          if (allowed !== null && !allowed.has(docId)) continue
          if (
            boostDocument(
              ctx.getExternalId(docId),
              dt.term,
              hasStoredFields
                ? readStoredFields(ctx.storedFields, docId)
                : undefined,
            )
          ) {
            out.add(docId)
          }
        }
      }
    }
  }
  return out
}

export function flatMatchIds(
  ctx: FlatSearchContext,
  query: string,
  searchOptions: SearchOptions,
): unknown[] {
  const { scratch, isShared, useArrayLookup } = acquireScratch(ctx.nextId)
  try {
    const normalized = normalizeStringQuery(
      query,
      searchOptions,
      ctx.queryParams,
    )
    const { specs, operator, fieldBoosts, options } = normalized
    const numSpecs = specs.length
    if (numSpecs === 0) return []
    assertCombinationOperator(operator)
    const op = operator.toLowerCase()
    const fields = resolveActiveFields(
      fieldBoosts.names,
      fieldBoosts.boosts,
      ctx,
    )
    const numFields = fields.ids.length
    if (numFields === 0) return []

    const boostDocument = options.boostDocument || undefined
    const specDerivedStart = new Int32Array(numSpecs + 1)
    const derivedTerms: DerivedTerm[] = []
    for (let s = 0; s < numSpecs; s++) {
      specDerivedStart[s] = derivedTerms.length
      const sp = specs[s]
      collectSpecDerivedTerms(
        ctx,
        sp.term,
        sp.prefix,
        maxFuzzyDistance(sp, options.maxFuzzy),
        normalized.prefixWeight,
        normalized.fuzzyWeight,
        boostDocument !== undefined,
        derivedTerms,
      )
      if (op === 'and' && derivedTerms.length === specDerivedStart[s]) {
        return []
      }
    }
    specDerivedStart[numSpecs] = derivedTerms.length
    if (op === 'and_not' && specDerivedStart[1] === 0) return []

    // Fast generation-stamped array path when boostDocument is absent and nextId <= MAX_SCRATCH_DOCS
    if (boostDocument === undefined && useArrayLookup) {
      const { postings } = ctx
      const allDocIds = postings.allDocIds
      const offsetsArr =
        postings.layout === 'dense'
          ? postings.denseOffsets
          : postings.sparseOffsets
      const lengthsArr =
        postings.layout === 'dense'
          ? postings.denseLengths
          : postings.sparseLengths
      const stamp = scratch.stamp
      let count = 0

      if (op === 'or' || numSpecs === 1) {
        const gen = reserveGens(scratch, 1)
        const limitSpecs = op === 'and_not' ? 1 : numSpecs
        let sorted = true
        let prevDoc = -1
        for (let s = 0; s < limitSpecs; s++) {
          for (let d = specDerivedStart[s]; d < specDerivedStart[s + 1]; d++) {
            const ti = derivedTerms[d].ti
            for (let f = 0; f < numFields; f++) {
              const slot = findPostingSlice(postings, ti, fields.ids[f])
              if (slot < 0) continue
              const off = offsetsArr[slot]
              const len = lengthsArr[slot]
              const end = off + len
              if (count + len > scratch.matchedDocs.length) {
                growMatchedDocs(scratch, count + len)
              }
              const matchedDocs = scratch.matchedDocs
              for (let i = off; i < end; i++) {
                const docId = allDocIds[i]
                if (stamp[docId] !== gen) {
                  stamp[docId] = gen
                  matchedDocs[count++] = docId
                  if (docId < prevDoc) sorted = false
                  prevDoc = docId
                }
              }
            }
          }
        }
        if (count === 0) return []
        if (!sorted && count > 256 && count * 12 >= ctx.nextId) {
          const ids = new Array<unknown>(count)
          let w = 0
          for (let docId = 0; docId < ctx.nextId; docId++) {
            if (stamp[docId] === gen) ids[w++] = ctx.getExternalId(docId)
          }
          return ids
        }
        const docs = scratch.matchedDocs.subarray(0, count)
        if (!sorted) docs.sort()
        const ids = new Array<unknown>(count)
        for (let i = 0; i < count; i++) ids[i] = ctx.getExternalId(docs[i])
        return ids
      }

      if (op === 'and') {
        const baseGen = reserveGens(scratch, numSpecs)
        if (
          !markSpecGateArray(
            ctx,
            derivedTerms,
            specDerivedStart[0],
            specDerivedStart[1],
            fields,
            stamp,
            0,
            baseGen,
            true,
          )
        ) {
          return []
        }
        for (let s = 1; s < numSpecs - 1; s++) {
          if (
            !markSpecGateArray(
              ctx,
              derivedTerms,
              specDerivedStart[s],
              specDerivedStart[s + 1],
              fields,
              stamp,
              baseGen + s - 1,
              baseGen + s,
              false,
            )
          ) {
            return []
          }
        }
        const prevGen = baseGen + numSpecs - 2
        const finalGen = baseGen + numSpecs - 1
        let sorted = true
        let prevDoc = -1
        for (
          let d = specDerivedStart[numSpecs - 1];
          d < specDerivedStart[numSpecs];
          d++
        ) {
          const ti = derivedTerms[d].ti
          for (let f = 0; f < numFields; f++) {
            const slot = findPostingSlice(postings, ti, fields.ids[f])
            if (slot < 0) continue
            const off = offsetsArr[slot]
            const len = lengthsArr[slot]
            const end = off + len
            if (count + len > scratch.matchedDocs.length) {
              growMatchedDocs(scratch, count + len)
            }
            const matchedDocs = scratch.matchedDocs
            for (let i = off; i < end; i++) {
              const docId = allDocIds[i]
              if (stamp[docId] === prevGen) {
                stamp[docId] = finalGen
                matchedDocs[count++] = docId
                if (docId < prevDoc) sorted = false
                prevDoc = docId
              }
            }
          }
        }
        if (count === 0) return []
        if (!sorted && count > 256 && count * 12 >= ctx.nextId) {
          const ids = new Array<unknown>(count)
          let w = 0
          for (let docId = 0; docId < ctx.nextId; docId++) {
            if (stamp[docId] === finalGen) ids[w++] = ctx.getExternalId(docId)
          }
          return ids
        }
        const docs = scratch.matchedDocs.subarray(0, count)
        if (!sorted) docs.sort()
        const ids = new Array<unknown>(count)
        for (let i = 0; i < count; i++) ids[i] = ctx.getExternalId(docs[i])
        return ids
      }

      // op === 'and_not' && numSpecs >= 2
      const gen0 = reserveGens(scratch, 2)
      const exclGen = gen0 + 1
      for (let d = specDerivedStart[0]; d < specDerivedStart[1]; d++) {
        const ti = derivedTerms[d].ti
        for (let f = 0; f < numFields; f++) {
          const slot = findPostingSlice(postings, ti, fields.ids[f])
          if (slot < 0) continue
          const off = offsetsArr[slot]
          const len = lengthsArr[slot]
          const end = off + len
          if (count + len > scratch.matchedDocs.length) {
            growMatchedDocs(scratch, count + len)
          }
          const matchedDocs = scratch.matchedDocs
          for (let i = off; i < end; i++) {
            const docId = allDocIds[i]
            if (stamp[docId] !== gen0) {
              stamp[docId] = gen0
              matchedDocs[count++] = docId
            }
          }
        }
      }
      if (count === 0) return []
      for (let s = 1; s < numSpecs; s++) {
        for (let d = specDerivedStart[s]; d < specDerivedStart[s + 1]; d++) {
          const ti = derivedTerms[d].ti
          for (let f = 0; f < numFields; f++) {
            const slot = findPostingSlice(postings, ti, fields.ids[f])
            if (slot < 0) continue
            const off = offsetsArr[slot]
            const end = off + lengthsArr[slot]
            for (let i = off; i < end; i++) {
              const docId = allDocIds[i]
              if (stamp[docId] === gen0) stamp[docId] = exclGen
            }
          }
        }
      }
      let write = 0
      const matchedDocs = scratch.matchedDocs
      for (let i = 0; i < count; i++) {
        const docId = matchedDocs[i]
        if (stamp[docId] === gen0) matchedDocs[write++] = docId
      }
      if (write === 0) return []
      const docs = matchedDocs.subarray(0, write)
      docs.sort()
      const ids = new Array<unknown>(write)
      for (let i = 0; i < write; i++) ids[i] = ctx.getExternalId(docs[i])
      return ids
    }

    // BitSet path for large corpora (> MAX_SCRATCH_DOCS), re-entrant calls, or boostDocument:
    // zero BM25 math, zero sorting, and zero re-normalization.
    const acc = collectSpecBitSet(
      ctx,
      derivedTerms,
      specDerivedStart[0],
      specDerivedStart[1],
      fields,
      boostDocument,
      null,
    )
    if (op === 'or') {
      for (let s = 1; s < numSpecs; s++) {
        const branch = collectSpecBitSet(
          ctx,
          derivedTerms,
          specDerivedStart[s],
          specDerivedStart[s + 1],
          fields,
          boostDocument,
          null,
        )
        acc.or(branch)
      }
    } else if (op === 'and') {
      for (let s = 1; s < numSpecs; s++) {
        if (acc.size === 0) return []
        const branch = collectSpecBitSet(
          ctx,
          derivedTerms,
          specDerivedStart[s],
          specDerivedStart[s + 1],
          fields,
          boostDocument,
          acc,
        )
        acc.and(branch)
      }
    } else {
      for (let s = 1; s < numSpecs; s++) {
        if (acc.size === 0) return []
        const branch = collectSpecBitSet(
          ctx,
          derivedTerms,
          specDerivedStart[s],
          specDerivedStart[s + 1],
          fields,
          boostDocument,
          acc,
        )
        acc.andNot(branch)
      }
    }
    const docs = acc.toArray()
    const ids = new Array<unknown>(docs.length)
    for (let i = 0; i < docs.length; i++) ids[i] = ctx.getExternalId(docs[i])
    return ids
  } finally {
    releaseScratch(scratch, isShared)
  }
}
