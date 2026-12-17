import { packTermsFromList } from './PackedRadixTree/packTermList'
import type { Options } from './searchTypes'
import { type FieldLengthArray } from './fieldLengthMatrix'
import type { FrozenAssembleParams } from './frozenTypes'
import { IncrementalPostingsAccumulator } from './incrementalPostings'
import { createIdToShortIdLookup } from './frozenIdLookup'
import { getFrozenDefault } from './searchDefaults'
import { frozenRuntimeOptions } from './frozenOptions'
import {
  buildFieldIds,
  collectFieldTermFreqsFromFieldInto,
  delimiterWidthAt,
  isDefaultProcessTerm,
  isDefaultTokenize,
  LATIN1_DELIMITER,
  resolveIndexingOptions,
  updateAvgFieldLength,
  type IndexingOptions,
} from './indexingCore'
import {
  createStoredFieldsLayout,
  resizeStoredFields,
  writeStoredField,
  type StoredFieldsLayout,
} from './storedFieldsLayout'

export interface FrozenIndexBuilderHints {
  /**
   * Pre-size per-document arrays when the final document count is known upfront.
   * Passed to {@link FrozenMiniSearch.fromAsyncIterable} or {@link createFrozenIndexBuilder}.
   */
  estimatedDocumentCount?: number
  /** Hint for initial growable posting column capacity per (term, field) slot. */
  estimatedPostingsPerSlot?: number
}

/** Incremental builder for {@link FrozenMiniSearch} without materializing a full `documents[]` array. */
export class FrozenIndexBuilder<T> {
  private _options: IndexingOptions<T>
  private readonly _fieldIds: { [key: string]: number }
  private readonly _fieldIdByIndex: Int32Array | null
  private readonly _fieldCount: number
  private readonly _termIndex: Map<string, number>
  private readonly _terms: string[]
  private readonly _postings: IncrementalPostingsAccumulator
  private _externalIds: unknown[]
  private _storedFields: StoredFieldsLayout
  private _fieldLengthData: FieldLengthArray
  private readonly _avgFieldLength: number[]
  private _seenIds: Set<unknown> | undefined
  private readonly _fieldTermFreqScratch = new Map<string, number>()
  private readonly _rawTokenScratch = new Set<string>()
  private readonly _tokenScratch: string[] = []
  private readonly _isDefaultStringify: boolean
  private readonly _isDefaultTokProc: boolean
  private readonly _hasDuplicateFields: boolean
  private _docTermStamp = new Uint16Array(0)
  private _docTermFreq = new Uint32Array(0)
  private _docTermList = new Int32Array(0)
  private _fieldGen = 0
  private _nextId: number
  private _frozen: boolean

  constructor(options: Options<T>, hints?: FrozenIndexBuilderHints) {
    this._options = resolveIndexingOptions(options)
    // Snapshot the configured fields array so later caller mutations cannot desync
    // positional field indices (`fIdx` / `_fieldIdByIndex`) from `_fieldIds`.
    const configuredFields = this._options.fields.slice()
    this._options.fields = configuredFields
    this._fieldIds = buildFieldIds(configuredFields)
    this._fieldCount = Object.keys(this._fieldIds).length
    this._hasDuplicateFields = this._fieldCount < configuredFields.length
    if (this._hasDuplicateFields) {
      const fieldIdByIndex = new Int32Array(configuredFields.length)
      for (let i = 0; i < configuredFields.length; i++) {
        fieldIdByIndex[i] = this._fieldIds[configuredFields[i]]
      }
      this._fieldIdByIndex = fieldIdByIndex
    } else {
      this._fieldIdByIndex = null
    }
    this._termIndex = new Map()
    this._terms = []
    const estimatedDocs = hints?.estimatedDocumentCount ?? 0
    const perSlot = hints?.estimatedPostingsPerSlot ?? 4
    this._postings = new IncrementalPostingsAccumulator(this._fieldCount, {
      estimatedTotalPostings:
        estimatedDocs > 0 ? estimatedDocs * perSlot : undefined,
    })
    this._avgFieldLength = new Array<number>(this._fieldCount).fill(0)
    this._isDefaultStringify =
      this._options.stringifyField === getFrozenDefault('stringifyField')
    this._isDefaultTokProc =
      isDefaultTokenize(this._options.tokenize) &&
      isDefaultProcessTerm(this._options.processTerm)
    this._nextId = 0
    this._frozen = false

    const estimated = hints?.estimatedDocumentCount
    this._storedFields = createStoredFieldsLayout(
      this._options.storeFields,
      estimated ?? 0,
    )
    const hasEst = estimated != null && estimated > 0
    this._externalIds = hasEst ? new Array(estimated) : []
    this._fieldLengthData = new Uint8Array(
      hasEst ? estimated * this._fieldCount : 0,
    )
  }

  /** Number of documents indexed so far (not yet frozen). */
  get documentCount(): number {
    return this._nextId
  }

  add(document: T): void {
    if (this._frozen) {
      throw new Error('FrozenIndexBuilder: cannot add after freezeParams()')
    }

    const {
      extractField,
      stringifyField,
      tokenize,
      processTerm,
      fields,
      idField,
      storeFields,
    } = this._options
    const id = extractField(document, idField)
    if (id == null) {
      throw new Error(
        `FrozenMiniSearch: document does not have ID field "${idField}"`,
      )
    }
    const shortId = this._nextId
    this.claimDocumentId(id, shortId)
    this._nextId = shortId + 1
    this._externalIds[shortId] = id

    const documentCount = shortId + 1

    const fieldCount = this._fieldCount
    const docBase = shortId * fieldCount
    const neededFl = docBase + fieldCount
    if (this._fieldLengthData.length < neededFl) {
      let nextCap = this._fieldLengthData.length || Math.max(64, neededFl)
      while (nextCap < neededFl) nextCap <<= 1
      const cur = this._fieldLengthData
      const grown =
        cur instanceof Uint8Array
          ? new Uint8Array(nextCap)
          : cur instanceof Uint16Array
            ? new Uint16Array(nextCap)
            : new Uint32Array(nextCap)
      grown.set(cur)
      this._fieldLengthData = grown
    }
    writeStoredField(
      this._storedFields,
      shortId,
      storeFields,
      extractField,
      document,
    )
    if (this._hasDuplicateFields) {
      const fieldIdByIndex = this._fieldIdByIndex!
      const perFieldFreqs = new Map<number, Map<string, number>>()
      try {
        for (let fIdx = 0; fIdx < fields.length; fIdx++) {
          const field = fields[fIdx]
          const fieldValue = extractField(document, field)
          if (fieldValue == null) continue
          const fieldText =
            typeof fieldValue === 'string' && this._isDefaultStringify
              ? fieldValue
              : stringifyField(fieldValue, field)
          const fieldId = fieldIdByIndex[fIdx]
          const { fieldLength } = collectFieldTermFreqsFromFieldInto(
            this._fieldTermFreqScratch,
            this._rawTokenScratch,
            this._tokenScratch,
            tokenize,
            fieldText,
            field,
            processTerm,
          )
          this.setFieldLength(docBase + fieldId, fieldLength)
          updateAvgFieldLength(
            this._avgFieldLength,
            fieldId,
            documentCount - 1,
            fieldLength,
          )
          let agg = perFieldFreqs.get(fieldId)
          if (agg === undefined) {
            agg = new Map<string, number>()
            perFieldFreqs.set(fieldId, agg)
          }
          for (const [term, freq] of this._fieldTermFreqScratch) {
            agg.set(term, (agg.get(term) ?? 0) + freq)
          }
        }
      } finally {
        const termIndex = this._termIndex
        const terms = this._terms
        const postings = this._postings
        for (const [fieldId, agg] of perFieldFreqs) {
          for (const [term, freq] of agg) {
            let ti = termIndex.get(term)
            if (ti === undefined) {
              ti = terms.length
              termIndex.set(term, ti)
              terms.push(term)
            }
            postings.append(ti, fieldId, shortId, freq)
          }
        }
      }
      return
    }

    const isDefaultStringify = this._isDefaultStringify
    const isDefaultTokProc = this._isDefaultTokProc

    for (let fIdx = 0; fIdx < fields.length; fIdx++) {
      const field = fields[fIdx]
      const fieldValue = extractField(document, field)
      if (fieldValue == null) continue

      const fieldText =
        typeof fieldValue === 'string' && isDefaultStringify
          ? fieldValue
          : stringifyField(fieldValue, field)
      const fieldId = fIdx

      if (isDefaultTokProc) {
        const fieldLength = this._indexDefaultFieldText(
          fieldText,
          fieldId,
          shortId,
        )
        this.setFieldLength(docBase + fieldId, fieldLength)
        updateAvgFieldLength(
          this._avgFieldLength,
          fieldId,
          documentCount - 1,
          fieldLength,
        )
        continue
      }

      const { fieldLength } = collectFieldTermFreqsFromFieldInto(
        this._fieldTermFreqScratch,
        this._rawTokenScratch,
        this._tokenScratch,
        tokenize,
        fieldText,
        field,
        processTerm,
      )

      this.setFieldLength(docBase + fieldId, fieldLength)
      updateAvgFieldLength(
        this._avgFieldLength,
        fieldId,
        documentCount - 1,
        fieldLength,
      )

      const termIndex = this._termIndex
      const terms = this._terms
      const postings = this._postings
      for (const [term, freq] of this._fieldTermFreqScratch) {
        let ti = termIndex.get(term)
        if (ti === undefined) {
          ti = terms.length
          termIndex.set(term, ti)
          terms.push(term)
        }
        postings.append(ti, fieldId, shortId, freq)
      }
    }
  }

  /**
   * Single-hash default field indexer: looks up each token directly in `_termIndex`
   * and counts per-field frequencies in a generation-stamped TypedArray (zero local Map).
   */
  private _indexDefaultFieldText(
    text: string,
    fieldId: number,
    shortId: number,
  ): number {
    if (typeof text !== 'string') {
      if ((text as unknown) instanceof String) text = String(text)
      else throw new TypeError('FrozenMiniSearch: field text must be a string')
    }
    let gen = (this._fieldGen + 1) & 0xffff
    if (gen === 0) {
      this._docTermStamp.fill(0)
      gen = 1
    }
    this._fieldGen = gen

    const termIndex = this._termIndex
    const terms = this._terms
    const rawTokenScratch = this._rawTokenScratch
    let stamp = this._docTermStamp
    let freq = this._docTermFreq
    let list = this._docTermList
    let docTermCount = 0

    const n = text.length
    let start = 0
    let i = 0
    let hasEmptyToken = false
    let useRawSet = false
    let tokenHasUpperOrNonAscii = false

    while (i <= n) {
      let runEnd = i
      const isEnd = i === n
      if (!isEnd) {
        const c = text.charCodeAt(i)
        if (c < 128) {
          if (LATIN1_DELIMITER[c] === 0) {
            if (c >= 65 && c <= 90) tokenHasUpperOrNonAscii = true
            i++
            continue
          }
          runEnd = i
          i++
          while (i < n) {
            const c2 = text.charCodeAt(i)
            if (c2 < 256) {
              if (LATIN1_DELIMITER[c2] === 0) break
              i++
            } else {
              const w = delimiterWidthAt(text, i) | 0
              if (w === 0) break
              i += w
            }
          }
        } else {
          const width = delimiterWidthAt(text, i) | 0
          if (width === 0) {
            tokenHasUpperOrNonAscii = true
            if (c >= 0xd800 && c <= 0xdbff) {
              const next = text.charCodeAt(i + 1)
              if (next >= 0xdc00 && next <= 0xdfff) {
                i += 2
                continue
              }
            }
            i++
            continue
          }
          runEnd = i
          i += width
          while (i < n) {
            const w = delimiterWidthAt(text, i) | 0
            if (w === 0) break
            i += w
          }
        }
      }

      if (start === runEnd) {
        hasEmptyToken = true
        if (useRawSet) rawTokenScratch.add('')
      } else {
        const raw = text.slice(start, runEnd)
        let term: string
        if (tokenHasUpperOrNonAscii) {
          term = raw.toLowerCase()
          if (term !== raw && !useRawSet) {
            rawTokenScratch.clear()
            for (let k = 0; k < docTermCount; k++) {
              rawTokenScratch.add(terms[list[k]])
            }
            if (hasEmptyToken) rawTokenScratch.add('')
            useRawSet = true
          }
        } else {
          term = raw
        }
        if (useRawSet) rawTokenScratch.add(raw)
        if (term) {
          let ti = termIndex.get(term)
          if (ti === undefined) {
            ti = terms.length
            termIndex.set(term, ti)
            terms.push(term)
            if (ti >= stamp.length) {
              let nextCap = stamp.length || 1024
              while (nextCap <= ti) nextCap <<= 1
              const newStamp = new Uint16Array(nextCap)
              newStamp.set(stamp)
              const newFreq = new Uint32Array(nextCap)
              newFreq.set(freq)
              stamp = newStamp
              freq = newFreq
              this._docTermStamp = stamp
              this._docTermFreq = freq
            }
          }
          if (stamp[ti] !== gen) {
            stamp[ti] = gen
            freq[ti] = 1
            if (docTermCount >= list.length) {
              const nextList = new Int32Array(
                list.length ? list.length << 1 : 256,
              )
              nextList.set(list)
              list = nextList
              this._docTermList = list
            }
            list[docTermCount++] = ti
          } else {
            freq[ti]++
          }
        }
      }
      tokenHasUpperOrNonAscii = false
      start = i
      if (isEnd) break
    }

    const postings = this._postings
    for (let k = 0; k < docTermCount; k++) {
      const ti = list[k]
      postings.append(ti, fieldId, shortId, freq[ti])
    }

    return useRawSet
      ? rawTokenScratch.size
      : docTermCount + (hasEmptyToken ? 1 : 0)
  }

  private setFieldLength(index: number, value: number): void {
    const cur = this._fieldLengthData
    if (cur instanceof Uint8Array) {
      if (value > 0xff) {
        const next =
          value > 0xffff
            ? new Uint32Array(cur.length)
            : new Uint16Array(cur.length)
        next.set(cur)
        next[index] = value
        this._fieldLengthData = next
        return
      }
      cur[index] = value
      return
    }
    if (cur instanceof Uint16Array) {
      if (value > 0xffff) {
        const next = new Uint32Array(cur.length)
        next.set(cur)
        next[index] = value
        this._fieldLengthData = next
        return
      }
      cur[index] = value
      return
    }
    cur[index] = value
  }

  private ensureSeenIds(upToShortId: number): Set<unknown> {
    if (this._seenIds != null) return this._seenIds

    const seenIds = new Set<unknown>()
    for (let i = 0; i < upToShortId; i++) {
      seenIds.add(this._externalIds[i])
    }
    this._seenIds = seenIds
    return seenIds
  }

  private claimDocumentId(id: unknown, shortId: number): void {
    if (this._seenIds == null && id === shortId) return

    const seenIds = this.ensureSeenIds(shortId)
    if (seenIds.has(id)) {
      throw new Error(`FrozenMiniSearch: duplicate ID ${id}`)
    }
    seenIds.add(id)
  }

  /**
   * Adds all the given documents to the index.
   *
   * @param documents  An array of documents to be indexed
   */
  addAll(documents: readonly T[]): void {
    for (const document of documents) this.add(document)
  }

  /**
   * Adds all the given documents to the index asynchronously.
   *
   * Returns a promise that resolves (to `undefined`) when the indexing is done.
   * This method is useful when indexing many documents, to avoid blocking the main
   * thread. The indexing is performed asynchronously and in chunks. Finalize with
   * {@link freezeFrozenIndexBuilder} when done.
   *
   * @param documents  An array of documents to be indexed
   * @param options  Configuration options
   * @return A promise resolving to `undefined` when the indexing is done
   */
  addAllAsync(
    documents: readonly T[],
    options: { chunkSize?: number } = {},
  ): Promise<void> {
    const { chunkSize = 10 } = options
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new Error('FrozenMiniSearch: chunkSize must be a positive integer')
    }
    const acc: { chunk: T[]; promise: Promise<void> } = {
      chunk: [],
      promise: Promise.resolve(),
    }

    const { chunk, promise } = documents.reduce(
      ({ chunk, promise }, document: T, i: number) => {
        chunk.push(document)
        if ((i + 1) % chunkSize === 0) {
          return {
            chunk: [],
            promise: promise
              .then(() => new Promise((resolve) => setTimeout(resolve, 0)))
              .then(() => this.addAll(chunk)),
          }
        } else {
          return { chunk, promise }
        }
      },
      acc,
    )

    return promise.then(() => this.addAll(chunk))
  }

  private releaseTransientState(): void {
    this._postings.release()
    this._termIndex.clear()
    this._terms.length = 0
    this._externalIds = []
    this._storedFields = createStoredFieldsLayout(this._options.storeFields, 0)
    this._fieldLengthData = new Uint8Array(0)
    this._avgFieldLength.length = 0
    this._seenIds?.clear()
    this._seenIds = undefined
    this._fieldTermFreqScratch.clear()
    this._rawTokenScratch.clear()
    this._tokenScratch.length = 0
    this._docTermStamp = new Uint16Array(0)
    this._docTermFreq = new Uint32Array(0)
    this._docTermList = new Int32Array(0)
    // This builder cannot be used again. Replace, rather than mutate, its
    // options so that query callbacks transferred to the index stay intact.
    this._options = resolveIndexingOptions({
      fields: this._options.fields,
      idField: this._options.idField,
      storeFields: this._options.storeFields,
    })
  }

  /**
   * Finalize this builder into assembly params. Call {@link freezeFrozenIndexBuilder}
   * to obtain a {@link FrozenMiniSearch} instance.
   */
  freezeParams(): FrozenAssembleParams<T> {
    if (this._frozen) {
      throw new Error('FrozenIndexBuilder: freezeParams() already called')
    }
    this._frozen = true

    try {
      return this.buildParams()
    } finally {
      // A failed freeze is terminal too: callers may keep the builder for
      // diagnostics, but it must no longer own documents or posting scratch.
      this.releaseTransientState()
    }
  }

  private buildParams(): FrozenAssembleParams<T> {
    const documentCount = this._nextId
    const termCount = this._terms.length
    const postings = this._postings.finalize(termCount, documentCount)

    // Term dedup and per-field scratch are no longer needed; drop them before
    // building the radix to keep freeze-time transient memory minimal.
    this._termIndex.clear()
    this._docTermStamp = new Uint16Array(0)
    this._docTermFreq = new Uint32Array(0)
    this._docTermList = new Int32Array(0)
    const index = packTermsFromList(this._terms)
    this._terms.length = 0

    const avgFieldLength = new Float32Array(this._fieldCount)
    for (let f = 0; f < this._fieldCount; f++) {
      avgFieldLength[f] = this._avgFieldLength[f] ?? 0
    }

    const flLen = documentCount * this._fieldCount
    const fieldLengthMatrix: FieldLengthArray =
      this._fieldLengthData.length === flLen
        ? this._fieldLengthData
        : this._fieldLengthData.slice(0, flLen)
    this._fieldLengthData = new Uint8Array(0)

    const externalIds =
      this._externalIds.length > documentCount
        ? this._externalIds.slice(0, documentCount)
        : this._externalIds
    const storedFields = resizeStoredFields(this._storedFields, documentCount)

    const idLookup = createIdToShortIdLookup(externalIds, documentCount)

    const params = {
      options: frozenRuntimeOptions(this._options),
      documentCount,
      nextId: documentCount,
      fieldIds: this._fieldIds,
      fieldCount: this._fieldCount,
      externalIds,
      idLookup,
      storedFields,
      fieldLengthMatrix,
      avgFieldLength,
      index,
      termCount,
      postings,
    }

    return params
  }
}

/** Create an incremental builder for {@link FrozenMiniSearch}. */
export function createFrozenIndexBuilder<T>(
  options: Options<T>,
  hints?: FrozenIndexBuilderHints,
): FrozenIndexBuilder<T> {
  return new FrozenIndexBuilder(options, hints)
}

export function buildFrozenParamsFromDocuments<T>(
  documents: readonly T[],
  options: Options<T>,
): FrozenAssembleParams<T> {
  const builder = createFrozenIndexBuilder<T>(options, {
    estimatedDocumentCount: documents.length,
  })
  builder.addAll(documents)
  return builder.freezeParams()
}
