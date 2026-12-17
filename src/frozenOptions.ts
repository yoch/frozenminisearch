import type { Options, OptionsWithDefaults } from './searchTypes'
import {
  defaultAutoSuggestOptions,
  defaultFrozenLoadOptions,
  defaultSearchOptions,
} from './searchDefaults'

/** Keep query callbacks, but discard ingestion-only closures after building. */
export function frozenRuntimeOptions<T>(
  options: OptionsWithDefaults<T>,
): OptionsWithDefaults<T> {
  return {
    ...defaultFrozenLoadOptions,
    fields: options.fields,
    idField: options.idField,
    storeFields: options.storeFields,
    tokenize: options.tokenize,
    processTerm: options.processTerm,
    searchOptions: options.searchOptions,
    autoSuggestOptions: options.autoSuggestOptions,
  }
}

export function assertFieldsMatchSnapshot(
  optionsFields: readonly string[],
  indexedFieldIds: { [field: string]: number },
): void {
  const snapNames = Object.keys(indexedFieldIds).sort()
  const optNames = [...new Set(optionsFields)].sort()
  if (
    snapNames.length !== optNames.length ||
    snapNames.some((name, i) => name !== optNames[i])
  ) {
    throw new Error(
      `FrozenMiniSearch: option "fields" must match the indexed fields exactly (expected: ${snapNames.join(', ')})`,
    )
  }
}

export function resolveFrozenOptions<T>(
  options: Options<T>,
  fallbackFields?: readonly string[],
): OptionsWithDefaults<T> {
  const fields = options?.fields ?? fallbackFields
  if (fields == null) {
    throw new Error('FrozenMiniSearch: option "fields" must be provided')
  }
  return {
    ...defaultFrozenLoadOptions,
    ...options,
    fields,
    storeFields: options.storeFields ?? defaultFrozenLoadOptions.storeFields,
    searchOptions: {
      ...defaultSearchOptions,
      ...(options.searchOptions || {}),
    },
    autoSuggestOptions: {
      ...defaultAutoSuggestOptions,
      ...(options.autoSuggestOptions || {}),
    },
  } as OptionsWithDefaults<T>
}
