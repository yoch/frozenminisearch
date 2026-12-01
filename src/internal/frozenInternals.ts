import type FrozenMiniSearchCore from '../FrozenMiniSearchCore'
import type { FrozenIndexBuilder } from '../frozenBuild'
import type { FieldLengthArray } from '../fieldLengthMatrix'
import { type FrozenTermIndex } from '../frozenTermIndex'
import { type FrozenPostingsLayout } from '../frozenPostings'
import type { OptionsWithDefaults } from '../frozenTypes'
import type { StoredFieldsLayout } from '../storedFieldsLayout'
import { readStoredFields } from '../storedFieldsLayout'
import type { Query, SearchOptions } from '../searchTypes'
import { finalizeRawSearchResults, type RawResult } from '../scoring'
import {
  executeQueryWithRunOptions,
  type QueryEngineParams,
} from '../queryEngine'
import type { QueryEngineRunOptions } from '../queryEngineGateLimits'

type FrozenInternalView<T = any> = {
  _options: OptionsWithDefaults<T>
  _index: FrozenTermIndex
  _getExternalId: (docId: number) => unknown
  _storedFields: StoredFieldsLayout
  _postings: FrozenPostingsLayout
  _queryEngineParams: QueryEngineParams
}

function viewOf<T>(frozen: FrozenMiniSearchCore<T>): FrozenInternalView<T> {
  return frozen as unknown as FrozenInternalView<T>
}

export function frozenTermIndex<T>(
  frozen: FrozenMiniSearchCore<T>,
): FrozenTermIndex {
  return viewOf(frozen)._index
}

export function frozenPostings<T>(
  frozen: FrozenMiniSearchCore<T>,
): FrozenPostingsLayout {
  return viewOf(frozen)._postings
}

export function frozenStoredFields<T>(
  frozen: FrozenMiniSearchCore<T>,
): StoredFieldsLayout {
  return viewOf(frozen)._storedFields
}

export interface FrozenBuilderInternalState {
  readonly terms: string[]
  readonly termIndex: Map<string, number>
  readonly externalIds: unknown[]
  readonly storedFields: StoredFieldsLayout
  readonly fieldLengthData: FieldLengthArray
  readonly avgFieldLength: number[]
  readonly fieldTermFreqScratch: Map<string, number>
  readonly rawTokenScratch: Set<string>
  readonly tokenScratch: string[]
  readonly seenIds: Set<unknown> | undefined
}

export function frozenBuilderState<T>(
  builder: FrozenIndexBuilder<T>,
): FrozenBuilderInternalState {
  const b = builder as unknown as {
    _terms: string[]
    _termIndex: Map<string, number>
    _externalIds: unknown[]
    _storedFields: StoredFieldsLayout
    _fieldLengthData: FieldLengthArray
    _avgFieldLength: number[]
    _fieldTermFreqScratch: Map<string, number>
    _rawTokenScratch: Set<string>
    _tokenScratch: string[]
    _seenIds: Set<unknown> | undefined
  }
  return {
    terms: b._terms,
    termIndex: b._termIndex,
    externalIds: b._externalIds,
    storedFields: b._storedFields,
    fieldLengthData: b._fieldLengthData,
    avgFieldLength: b._avgFieldLength,
    fieldTermFreqScratch: b._fieldTermFreqScratch,
    rawTokenScratch: b._rawTokenScratch,
    tokenScratch: b._tokenScratch,
    seenIds: b._seenIds,
  }
}

function frozenQueryEngineParams<T>(
  frozen: FrozenMiniSearchCore<T>,
): QueryEngineParams {
  return viewOf(frozen)._queryEngineParams
}

/** Raw scored results; `trackMatch: false` leaves `match` undefined, as `matchInfo: false` does. */
export function executeRaw<T>(
  frozen: FrozenMiniSearchCore<T>,
  query: Query,
  searchOptions: SearchOptions = {},
  trackMatch = true,
): RawResult {
  const params = frozenQueryEngineParams(frozen)
  return executeQueryWithRunOptions(
    query,
    searchOptions,
    trackMatch ? params : { ...params, trackMatch },
  )
}

export function executeRawWithRunOptions<T>(
  frozen: FrozenMiniSearchCore<T>,
  query: Query,
  searchOptions: SearchOptions = {},
  run?: QueryEngineRunOptions,
): RawResult {
  return executeQueryWithRunOptions(
    query,
    searchOptions,
    frozenQueryEngineParams(frozen),
    run,
  )
}

export function finalizeRaw<T>(
  frozen: FrozenMiniSearchCore<T>,
  raw: RawResult,
  query: Query,
  searchOptions: SearchOptions = {},
) {
  const view = viewOf(frozen)
  return finalizeRawSearchResults(
    raw,
    query,
    searchOptions,
    view._options.searchOptions,
    view._getExternalId,
    undefined,
    view._storedFields,
  )
}

export function mergedAutoSuggestOptions<T>(
  frozen: FrozenMiniSearchCore<T>,
  autoSuggestOptions: SearchOptions = {},
): SearchOptions {
  return {
    ...viewOf(frozen)._options.autoSuggestOptions,
    ...autoSuggestOptions,
  }
}

export function searchWithRunOptions<T>(
  frozen: FrozenMiniSearchCore<T>,
  query: Query,
  searchOptions: SearchOptions = {},
  run?: QueryEngineRunOptions,
) {
  const view = viewOf(frozen)
  const raw = executeRawWithRunOptions(frozen, query, searchOptions, run)
  return finalizeRawSearchResults(
    raw,
    query,
    searchOptions,
    view._options.searchOptions,
    view._getExternalId,
    (docId) => readStoredFields(view._storedFields, docId),
  )
}
