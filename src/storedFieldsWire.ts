import {
  allocBytes,
  ByteWriter,
  readU32LE,
  readUtf8,
  type BinaryBytes,
} from './binaryBytes'
import { invalidFrozenIndex, parseSnapshotJson } from './frozenErrors'
import {
  createStoredFieldsLayout,
  readStoredFields,
  storedFieldsFromRows,
  type StoredFieldsLayout,
} from './storedFieldsLayout'

/**
 * Table of `nextId` u32 (heap offset + 1, 0 for no row), then the heap of
 * length-prefixed JSON rows in document order.
 */
function writeStoredFieldsSection(
  nextId: number,
  rowJson: (shortId: number) => string | undefined,
): BinaryBytes {
  const tableBytes = nextId * 4
  const writer = new ByteWriter(
    tableBytes + Math.min(nextId * 32, 4 * 1024 * 1024),
  )
  writer.skip(tableBytes)
  for (let i = 0; i < nextId; i++) {
    const json = rowJson(i)
    if (json === undefined) continue
    writer.setU32(i * 4, writer.length - tableBytes + 1)
    writer.lengthPrefixedUtf8(json)
  }
  return writer.finish()
}

/** Row array → MSv5 StoredFields section (internal wire format + snapshot compatibility). */
export function buildStoredFieldsRowsWireSection(
  storedFields: readonly (Record<string, unknown> | undefined)[],
  nextId: number,
): BinaryBytes {
  return writeStoredFieldsSection(nextId, (i) => {
    const row = storedFields[i]
    if (row == null) return undefined
    return JSON.stringify(row)
  })
}

function needsKeyedJsonStringify(value: unknown): boolean {
  if (value === null) return false
  const t = typeof value
  return t === 'object' || t === 'function' || t === 'bigint'
}

/** MSv5 StoredFields section from {@link StoredFieldsLayout} (no intermediate row array). */
export function buildStoredFieldsWireSection(
  layout: StoredFieldsLayout,
  nextId: number,
): BinaryBytes {
  if (layout.kind === 'multi') {
    return buildStoredFieldsRowsWireSection(layout.rows, nextId)
  }
  if (layout.kind === 'none') return allocBytes(nextId * 4)

  if (layout.kind === 'columns') {
    const { fields, columns, missing } = layout
    const numCols = fields.length
    const toJsonCol = fields.indexOf('toJSON')
    const keyPrefixes = fields.map((f) => `${JSON.stringify(f)}:`)
    return writeStoredFieldsSection(nextId, (i) => {
      if (missing !== undefined && (missing[i >> 3] & (1 << (i & 7))) !== 0) {
        return undefined
      }
      if (toJsonCol >= 0 && typeof columns[toJsonCol][i] === 'function') {
        return JSON.stringify(readStoredFields(layout, i))
      }
      let json = '{'
      let first = true
      for (let c = 0; c < numCols; c++) {
        const value = columns[c][i]
        if (value === undefined) continue
        if (needsKeyedJsonStringify(value)) {
          const pair = JSON.stringify({ [fields[c]]: value }).slice(1, -1)
          if (pair.length === 0) continue
          json += (first ? '' : ',') + pair
          first = false
          continue
        }
        const vJson = JSON.stringify(value)
        if (vJson === undefined) continue
        json += (first ? '' : ',') + keyPrefixes[c] + vJson
        first = false
      }
      return `${json}}`
    })
  }

  const { field, values } = layout
  const isToJsonField = field === 'toJSON'
  const prefix = `{"${JSON.stringify(field).slice(1, -1)}":`
  return writeStoredFieldsSection(nextId, (i) => {
    const value = values[i]
    if (value === undefined) return undefined
    if (isToJsonField && typeof value === 'function') {
      return JSON.stringify({ [field]: value })
    }
    if (needsKeyedJsonStringify(value)) {
      return JSON.stringify({ [field]: value })
    }
    const vJson = JSON.stringify(value)
    return vJson === undefined ? '{}' : `${prefix}${vJson}}`
  })
}

function storedFieldsTableEnd(
  storedOff: number,
  nextId: number,
  sectionEnd: number,
): number {
  const tableEnd = storedOff + nextId * 4
  if (tableEnd > sectionEnd) {
    throw invalidFrozenIndex('stored fields table out of bounds')
  }
  return tableEnd
}

type StoredFieldsCursor = { rel: number }

function readStoredFieldJsonAt(
  buf: BinaryBytes,
  tableEnd: number,
  sectionEnd: number,
  rel: number,
  cursor: StoredFieldsCursor,
): Record<string, unknown> {
  if (rel !== cursor.rel) {
    throw invalidFrozenIndex('stored fields entry offset out of order')
  }
  const entryOff = tableEnd + rel - 1
  if (entryOff + 4 > sectionEnd) {
    throw invalidFrozenIndex('stored fields entry offset out of bounds')
  }
  const jsonLen = readU32LE(buf, entryOff)
  if (entryOff + 4 + jsonLen > sectionEnd) {
    throw invalidFrozenIndex('stored fields JSON out of bounds')
  }
  cursor.rel = rel + 4 + jsonLen
  const parsed = parseSnapshotJson(
    readUtf8(buf, entryOff + 4, entryOff + 4 + jsonLen),
    'stored fields row',
  )
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidFrozenIndex('stored fields row is not an object')
  }
  return parsed as Record<string, unknown>
}

function assertStoredFieldsHeapConsumed(
  tableEnd: number,
  sectionEnd: number,
  cursor: StoredFieldsCursor,
): void {
  if (tableEnd + cursor.rel - 1 !== sectionEnd) {
    throw invalidFrozenIndex('stored fields section size mismatch')
  }
}

/**
 * Stream-decode a stored-fields heap row-by-row with strict per-row JSON validation
 * directly into a columnar layout (`single` or `columns`) without retaining parsed
 * row objects at rest. Falls back to `multi` if any row has keys outside `storeFields`.
 */
function isSparseStoredFieldsTable(
  buf: BinaryBytes,
  storedOff: number,
  tableEnd: number,
  nextId: number,
  sectionEnd: number,
  numCols: number,
): boolean {
  const cursor: StoredFieldsCursor = { rel: 1 }
  let populated = 0
  for (let i = 0; i < nextId; i++) {
    const rel = readU32LE(buf, storedOff + i * 4)
    if (rel === 0) continue
    const row = readStoredFieldJsonAt(buf, tableEnd, sectionEnd, rel, cursor)
    populated += Object.keys(row).length
  }
  return populated * 2 < numCols * nextId
}

function readStoredFieldsColumnar(
  buf: BinaryBytes,
  storedOff: number,
  tableEnd: number,
  nextId: number,
  sectionEnd: number,
  storeFields: readonly string[],
): StoredFieldsLayout {
  // For 4+ configured fields, scan occupancy across the full table without retaining row
  // objects so sparse snapshots stay row-backed while dense ones stream directly into columns.
  if (
    storeFields.length >= 4 &&
    nextId > 0 &&
    isSparseStoredFieldsTable(
      buf,
      storedOff,
      tableEnd,
      nextId,
      sectionEnd,
      storeFields.length,
    )
  ) {
    const rows = readStoredFieldsRowsSection(buf, storedOff, nextId, sectionEnd)
    return storedFieldsFromRows(rows, storeFields)
  }
  const layout = createStoredFieldsLayout(storeFields, nextId)
  if (layout.kind === 'none') {
    assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, { rel: 1 })
    return layout
  }
  if (layout.kind === 'multi') {
    const rows = readStoredFieldsRowsSection(buf, storedOff, nextId, sectionEnd)
    return storedFieldsFromRows(rows, storeFields)
  }

  const isSingle = layout.kind === 'single'
  const singleField = isSingle ? layout.field : ''
  const singleValues = isSingle ? layout.values : null
  const fields = layout.kind === 'columns' ? layout.fields : null
  const columns = layout.kind === 'columns' ? layout.columns : null
  const numCols = fields !== null ? fields.length : 0
  let colPosMap: Map<string, number> | null = null
  if (fields !== null) {
    colPosMap = new Map<string, number>()
    for (let c = 0; c < numCols; c++) colPosMap.set(fields[c], c)
  }
  let hasWrittenColRow = false
  let missing: Uint8Array | undefined
  const cursor: StoredFieldsCursor = { rel: 1 }

  for (let i = 0; i < nextId; i++) {
    const rel = readU32LE(buf, storedOff + i * 4)
    if (rel === 0) {
      if (!isSingle) {
        if (missing === undefined) missing = new Uint8Array((nextId + 7) >> 3)
        missing[i >> 3] |= 1 << (i & 7)
      }
      continue
    }
    const row = readStoredFieldJsonAt(buf, tableEnd, sectionEnd, rel, cursor)
    if (isSingle) {
      const keys = Object.keys(row)
      let extraKey = false
      for (let k = 0; k < keys.length; k++) {
        if (keys[k] !== singleField) {
          extraKey = true
          break
        }
      }
      if (extraKey) {
        const rows: (Record<string, unknown> | undefined)[] = new Array(nextId)
        for (let prev = 0; prev < i; prev++) {
          if (readU32LE(buf, storedOff + prev * 4) === 0) continue
          const v = singleValues![prev]
          const rec: Record<string, unknown> = {}
          if (v !== undefined) {
            if (singleField === '__proto__') {
              Object.defineProperty(rec, singleField, {
                value: v,
                writable: true,
                enumerable: true,
                configurable: true,
              })
            } else {
              rec[singleField] = v
            }
          }
          rows[prev] = rec
        }
        rows[i] = row
        for (let j = i + 1; j < nextId; j++) {
          const r2 = readU32LE(buf, storedOff + j * 4)
          if (r2 === 0) continue
          rows[j] = readStoredFieldJsonAt(buf, tableEnd, sectionEnd, r2, cursor)
        }
        assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, cursor)
        return storedFieldsFromRows(rows, storeFields)
      }
      singleValues![i] = Object.hasOwn(row, singleField)
        ? row[singleField]
        : undefined
    } else {
      const keys = Object.keys(row)
      let extraKey = false
      let orderMismatch = false
      let lastColPos = -1
      for (let k = 0; k < keys.length; k++) {
        const colPos = colPosMap!.get(keys[k])
        if (colPos === undefined) {
          extraKey = true
          break
        }
        if (colPos <= lastColPos) {
          orderMismatch = true
        }
        lastColPos = colPos
      }
      if (!extraKey && orderMismatch) {
        if (!hasWrittenColRow && keys.length === numCols) {
          // Adopt the snapshot's exact key order before any column values are written.
          for (let c = 0; c < numCols; c++) {
            fields![c] = keys[c]
            colPosMap!.set(keys[c], c)
          }
        } else {
          extraKey = true
        }
      }
      if (extraKey) {
        // Materialize prior rows + continue in strict `multi` mode so extra keys are preserved.
        const rows: (Record<string, unknown> | undefined)[] = new Array(nextId)
        for (let prev = 0; prev < i; prev++) {
          if (
            missing !== undefined &&
            (missing[prev >> 3] & (1 << (prev & 7))) !== 0
          ) {
            rows[prev] = undefined
            continue
          }
          const rec: Record<string, unknown> = {}
          for (let c = 0; c < numCols; c++) {
            const v = columns![c][prev]
            if (v !== undefined) {
              const f = fields![c]
              if (f === '__proto__') {
                Object.defineProperty(rec, f, {
                  value: v,
                  writable: true,
                  enumerable: true,
                  configurable: true,
                })
              } else {
                rec[f] = v
              }
            }
          }
          rows[prev] = rec
        }
        rows[i] = row
        for (let j = i + 1; j < nextId; j++) {
          const r2 = readU32LE(buf, storedOff + j * 4)
          if (r2 === 0) continue
          rows[j] = readStoredFieldJsonAt(buf, tableEnd, sectionEnd, r2, cursor)
        }
        assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, cursor)
        return storedFieldsFromRows(rows, storeFields)
      }
      if (keys.length > 0) hasWrittenColRow = true
      for (let c = 0; c < numCols; c++) {
        const f = fields![c]
        columns![c][i] = Object.hasOwn(row, f) ? row[f] : undefined
      }
    }
  }

  assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, cursor)
  if (layout.kind === 'columns' && missing !== undefined) {
    layout.missing = missing
  }
  return layout
}

/** MSv5 StoredFields section → layout (skips row retention when storeFields hint allows). */
export function readStoredFieldsWireSection(
  buf: BinaryBytes,
  storedOff: number,
  nextId: number,
  sectionEnd: number,
  storeFields: readonly string[] = [],
): StoredFieldsLayout {
  const tableEnd = storedFieldsTableEnd(storedOff, nextId, sectionEnd)
  const normalizedStoreFields = Array.from(storeFields, String)

  if (normalizedStoreFields.length === 0) {
    let hasAny = false
    for (let i = 0; i < nextId; i++) {
      if (readU32LE(buf, storedOff + i * 4) !== 0) {
        hasAny = true
        break
      }
    }
    if (!hasAny) {
      assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, { rel: 1 })
      return { kind: 'none' }
    }
    const rows = readStoredFieldsRowsSection(buf, storedOff, nextId, sectionEnd)
    return storedFieldsFromRows(rows, storeFields)
  }

  return readStoredFieldsColumnar(
    buf,
    storedOff,
    tableEnd,
    nextId,
    sectionEnd,
    normalizedStoreFields,
  )
}

/** MSv5 StoredFields section → row array (strict per-row validation). */
export function readStoredFieldsRowsSection(
  buf: BinaryBytes,
  storedOff: number,
  nextId: number,
  sectionEnd: number,
): (Record<string, unknown> | undefined)[] {
  const tableEnd = storedFieldsTableEnd(storedOff, nextId, sectionEnd)
  const rows: (Record<string, unknown> | undefined)[] = new Array(nextId)
  const cursor: StoredFieldsCursor = { rel: 1 }
  for (let i = 0; i < nextId; i++) {
    const rel = readU32LE(buf, storedOff + i * 4)
    if (rel === 0) continue
    rows[i] = readStoredFieldJsonAt(buf, tableEnd, sectionEnd, rel, cursor)
  }
  assertStoredFieldsHeapConsumed(tableEnd, sectionEnd, cursor)
  return rows
}
