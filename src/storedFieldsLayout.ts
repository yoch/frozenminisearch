/**
 * Runtime stored fields.
 * - Single store field → one column (`single`, no per-doc Record at rest).
 * - Multiple known store fields → N flat columns (`columns`, zero per-doc Record objects at rest).
 * - Unknown schema (binary load without `storeFields` hint, or extra keys) → row records (`multi`).
 * Wire format stays row JSON; encode/decode skip intermediate row objects when layout is columnar.
 */

export type StoredFieldsLayout =
  | { kind: 'none' }
  | { kind: 'single'; field: string; values: unknown[] }
  | {
      kind: 'columns'
      fields: string[]
      columns: unknown[][]
      missing?: Uint8Array
    }
  | { kind: 'multi'; rows: (Record<string, unknown> | undefined)[] }

interface MultiLayoutMeta {
  readonly protoSafe: boolean
  readonly hasScore: boolean
  exposed: boolean
}

const multiMeta = new WeakMap<StoredFieldsLayout, MultiLayoutMeta>()

function computeMultiMeta(
  rows: readonly (Record<string, unknown> | undefined)[],
): MultiLayoutMeta {
  let protoSafe = true
  let hasScore = false
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row == null) continue
    if (protoSafe && Object.hasOwn(row, '__proto__')) protoSafe = false
    if (!hasScore && Object.hasOwn(row, 'score')) hasScore = true
    if (!protoSafe && hasScore) break
  }
  return { protoSafe, hasScore, exposed: false }
}

function isProtoSafeList(fields: readonly string[]): boolean {
  for (let i = 0; i < fields.length; i++) {
    if (fields[i] === '__proto__') return false
  }
  return true
}

function isArrayIndexKey(k: string): boolean {
  const len = k.length
  if (len === 0 || len > 10) return false
  const c0 = k.charCodeAt(0)
  if (c0 < 48 || c0 > 57) return false
  if (c0 === 48) return len === 1
  let n = c0 - 48
  for (let i = 1; i < len; i++) {
    const c = k.charCodeAt(i)
    if (c < 48 || c > 57) return false
    n = n * 10 + (c - 48)
  }
  return n < 0xffffffff
}

function normalizeStoreFields(storeFields: Iterable<unknown>): string[] {
  return Array.from(storeFields, String)
}

function uniqueFieldNames(normalized: readonly string[]): string[] {
  const seen = new Set<string>()
  const nums: number[] = []
  const strs: string[] = []
  for (let i = 0; i < normalized.length; i++) {
    const f = normalized[i]
    if (!seen.has(f)) {
      seen.add(f)
      if (isArrayIndexKey(f)) nums.push(Number(f))
      else strs.push(f)
    }
  }
  if (nums.length === 0) return strs
  nums.sort((a, b) => a - b)
  const out = new Array<string>(nums.length + strs.length)
  for (let i = 0; i < nums.length; i++) out[i] = String(nums[i])
  for (let i = 0; i < strs.length; i++) out[nums.length + i] = strs[i]
  return out
}

function isMissingBit(
  missing: Uint8Array | undefined,
  shortId: number,
): boolean {
  return (
    missing !== undefined &&
    (missing[shortId >> 3] & (1 << (shortId & 7))) !== 0
  )
}

export function createStoredFieldsLayout(
  storeFields: readonly string[],
  capacity = 0,
): StoredFieldsLayout {
  const normalized = normalizeStoreFields(storeFields)
  if (normalized.length === 0) return { kind: 'none' }
  const unique = uniqueFieldNames(normalized)
  if (!isProtoSafeList(unique)) {
    const layout: StoredFieldsLayout = {
      kind: 'multi',
      rows: new Array(capacity),
    }
    multiMeta.set(layout, {
      protoSafe: false,
      hasScore: unique.includes('score'),
      exposed: false,
    })
    return layout
  }
  if (normalized.length === 1) {
    return {
      kind: 'single',
      field: unique[0],
      values: new Array(capacity),
    }
  }
  const columns: unknown[][] = new Array(unique.length)
  for (let c = 0; c < unique.length; c++) {
    columns[c] = new Array(capacity)
  }
  const layout: StoredFieldsLayout = {
    kind: 'columns',
    fields: unique,
    columns,
  }
  multiMeta.set(layout, {
    protoSafe: true,
    hasScore: unique.includes('score'),
    exposed: false,
  })
  return layout
}

export function writeStoredField<T>(
  layout: StoredFieldsLayout,
  shortId: number,
  storeFields: readonly string[],
  extractField: (document: T, fieldName: string) => unknown,
  document: T,
): void {
  if (layout.kind === 'none') return
  if (layout.kind === 'single') {
    layout.values[shortId] = extractField(document, layout.field)
    return
  }
  if (layout.kind === 'columns') {
    const { fields, columns } = layout
    const sameOrder =
      Array.isArray(storeFields) &&
      storeFields.length === fields.length &&
      fields.every((f, idx) => String(storeFields[idx]) === f)
    if (sameOrder) {
      for (let c = 0; c < fields.length; c++) {
        columns[c][shortId] = extractField(document, fields[c])
      }
      return
    }
    for (const rawName of storeFields) {
      const name = String(rawName)
      const value = extractField(document, rawName)
      const col = fields.indexOf(name)
      if (col >= 0 && value !== undefined) columns[col][shortId] = value
    }
    return
  }
  const row: Record<string, unknown> = {}
  for (const rawName of storeFields) {
    const name = String(rawName)
    const value = extractField(document, rawName)
    if (value !== undefined) row[name] = value
  }
  layout.rows[shortId] = row
}

/** Whether any stored field in this layout can overwrite `result.score`. */
export function storedFieldsMayOverwriteScore(
  layout: StoredFieldsLayout,
): boolean {
  if (layout.kind === 'none') return false
  if (layout.kind === 'single') return layout.field === 'score'
  if (layout.kind === 'columns') return layout.fields.includes('score')
  const meta = multiMeta.get(layout)
  return meta === undefined ? true : meta.hasScore || meta.exposed
}

/** Materialize API/wire row for one document. */
export function readStoredFields(
  layout: StoredFieldsLayout,
  shortId: number,
): Record<string, unknown> | undefined {
  if (layout.kind === 'none') return undefined
  if (layout.kind === 'multi') {
    const row = layout.rows[shortId]
    if (row != null) {
      const meta = multiMeta.get(layout)
      if (meta !== undefined) meta.exposed = true
    }
    return row
  }
  if (layout.kind === 'single') {
    const value = layout.values[shortId]
    if (value === undefined) return {}
    if (layout.field === '__proto__') {
      const row: Record<string, unknown> = {}
      defineOwn(row, '__proto__', value)
      return row
    }
    return { [layout.field]: value }
  }
  if (isMissingBit(layout.missing, shortId)) return undefined
  const { fields, columns } = layout
  const row: Record<string, unknown> = {}
  for (let c = 0; c < fields.length; c++) {
    const value = columns[c][shortId]
    if (value !== undefined) {
      const field = fields[c]
      if (field === '__proto__') defineOwn(row, field, value)
      else row[field] = value
    }
  }
  return row
}

/** Copy stored fields onto a public search result without materializing a row object. */
export function assignStoredFields(
  layout: StoredFieldsLayout,
  shortId: number,
  target: Record<string, unknown>,
): void {
  if (layout.kind === 'none') return
  if (layout.kind === 'single') {
    const value = layout.values[shortId]
    if (value === undefined) return
    if (layout.field === '__proto__') defineOwn(target, layout.field, value)
    else target[layout.field] = value
    return
  }
  if (layout.kind === 'columns') {
    if (isMissingBit(layout.missing, shortId)) return
    const { fields, columns } = layout
    const meta = multiMeta.get(layout)
    if (meta === undefined || meta.protoSafe) {
      if (fields.length === 2) {
        const v0 = columns[0][shortId]
        if (v0 !== undefined) target[fields[0]] = v0
        const v1 = columns[1][shortId]
        if (v1 !== undefined) target[fields[1]] = v1
        return
      }
      if (fields.length === 3) {
        const v0 = columns[0][shortId]
        if (v0 !== undefined) target[fields[0]] = v0
        const v1 = columns[1][shortId]
        if (v1 !== undefined) target[fields[1]] = v1
        const v2 = columns[2][shortId]
        if (v2 !== undefined) target[fields[2]] = v2
        return
      }
      for (let c = 0; c < fields.length; c++) {
        const v = columns[c][shortId]
        if (v !== undefined) target[fields[c]] = v
      }
      return
    }
    for (let c = 0; c < fields.length; c++) {
      const v = columns[c][shortId]
      if (v !== undefined) {
        const field = fields[c]
        if (field === '__proto__') defineOwn(target, field, v)
        else target[field] = v
      }
    }
    return
  }
  const row = layout.rows[shortId]
  if (row == null) return
  assignStoredRow(target, row)
}

function defineOwn(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

/**
 * `Object.assign(target, row)`, except that a `__proto__` key becomes an own property
 * instead of going through the setter and swapping the target's prototype.
 */
export function assignStoredRow(
  target: Record<string, unknown>,
  row: Record<string, unknown>,
): void {
  if (!Object.hasOwn(row, '__proto__')) {
    Object.assign(target, row)
    return
  }
  for (const key of Object.keys(row)) defineOwn(target, key, row[key])
}

export function resizeStoredFields(
  layout: StoredFieldsLayout,
  length: number,
): StoredFieldsLayout {
  if (layout.kind === 'none') return layout
  if (layout.kind === 'single') {
    return layout.values.length <= length
      ? layout
      : {
          kind: 'single',
          field: layout.field,
          values: layout.values.slice(0, length),
        }
  }
  if (layout.kind === 'columns') {
    const curLen = layout.columns[0]?.length ?? 0
    if (curLen <= length) return layout
    const columns = layout.columns.map((col) => col.slice(0, length))
    const missing =
      layout.missing !== undefined
        ? layout.missing.slice(0, (length + 7) >> 3)
        : undefined
    const next: StoredFieldsLayout =
      missing !== undefined
        ? { kind: 'columns', fields: layout.fields, columns, missing }
        : { kind: 'columns', fields: layout.fields, columns }
    const meta = multiMeta.get(layout)
    if (meta !== undefined) multiMeta.set(next, meta)
    return next
  }
  if (layout.rows.length <= length) return layout
  const next: StoredFieldsLayout = {
    kind: 'multi',
    rows: layout.rows.slice(0, length),
  }
  const meta = multiMeta.get(layout)
  if (meta !== undefined) multiMeta.set(next, meta)
  return next
}

export function cloneStoredFields(
  layout: StoredFieldsLayout,
): StoredFieldsLayout {
  if (layout.kind === 'none') return layout
  if (layout.kind === 'single') {
    return {
      kind: 'single',
      field: layout.field,
      values: layout.values.slice(),
    }
  }
  if (layout.kind === 'columns') {
    const columns = layout.columns.map((col) => col.slice())
    const missing =
      layout.missing !== undefined ? layout.missing.slice() : undefined
    const next: StoredFieldsLayout =
      missing !== undefined
        ? { kind: 'columns', fields: layout.fields.slice(), columns, missing }
        : { kind: 'columns', fields: layout.fields.slice(), columns }
    const meta = multiMeta.get(layout)
    if (meta !== undefined) multiMeta.set(next, meta)
    return next
  }
  const next: StoredFieldsLayout = { kind: 'multi', rows: layout.rows.slice() }
  const meta = multiMeta.get(layout)
  if (meta !== undefined) multiMeta.set(next, meta)
  return next
}

/** Import from wire rows or MiniSearch snapshot. Empty storeFields + non-empty rows → multi (binary load without options). */
export function storedFieldsFromRows(
  rows: (Record<string, unknown> | undefined)[],
  storeFields: readonly string[],
): StoredFieldsLayout {
  const normalized = normalizeStoreFields(storeFields)
  if (normalized.length === 0) {
    let hasAny = false
    let protoSafe = true
    let hasScore = false
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (row != null) {
        if (protoSafe && Object.hasOwn(row, '__proto__')) protoSafe = false
        if (!hasScore && Object.hasOwn(row, 'score')) hasScore = true
        if (!hasAny && Object.keys(row).length > 0) hasAny = true
      }
    }
    if (!hasAny) return { kind: 'none' }
    const layout: StoredFieldsLayout = { kind: 'multi', rows }
    multiMeta.set(layout, { protoSafe, hasScore, exposed: false })
    return layout
  }
  const unique = uniqueFieldNames(normalized)
  if (!isProtoSafeList(unique)) {
    const layout: StoredFieldsLayout = { kind: 'multi', rows }
    multiMeta.set(layout, computeMultiMeta(rows))
    return layout
  }
  if (normalized.length === 1) {
    const field = unique[0]
    const values = new Array(rows.length)
    let canUseSingle = true
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (row == null) continue
      const keys = Object.keys(row)
      for (let k = 0; k < keys.length; k++) {
        if (keys[k] !== field) {
          canUseSingle = false
          break
        }
      }
      if (!canUseSingle) break
      values[i] = Object.hasOwn(row, field) ? row[field] : undefined
    }
    if (canUseSingle) {
      return { kind: 'single', field, values }
    }
    const layout: StoredFieldsLayout = { kind: 'multi', rows }
    multiMeta.set(layout, computeMultiMeta(rows))
    return layout
  }

  // Check if all rows only contain keys from `unique` in a single consistent key order.
  // Prefer a full row's key order if one exists (preserving original snapshot key order
  // even when `storeFields` is passed in another order), otherwise use `unique`
  // (already in canonical `Object.keys` order) so optional fields missing on row 0
  // never break columnar packing.
  const fieldSet = new Set(unique)
  let ordered: string[] = unique
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row == null) continue
    const keys = Object.keys(row)
    if (keys.length === unique.length) {
      let allKnown = true
      for (let k = 0; k < keys.length; k++) {
        if (!fieldSet.has(keys[k])) {
          allKnown = false
          break
        }
      }
      if (allKnown) {
        ordered = keys
        break
      }
    }
  }

  const numCols = ordered.length
  const colIndex = new Map<string, number>()
  for (let c = 0; c < numCols; c++) colIndex.set(ordered[c], c)

  let canUseColumns = true
  let populatedCells = 0
  let missingCount = 0
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row === null) {
      canUseColumns = false
      break
    }
    if (row === undefined) {
      missingCount++
      continue
    }
    const keys = Object.keys(row)
    let lastPos = -1
    for (let k = 0; k < keys.length; k++) {
      const pos = colIndex.get(keys[k])
      if (pos === undefined || pos <= lastPos) {
        canUseColumns = false
        break
      }
      lastPos = pos
    }
    if (!canUseColumns) break
    populatedCells += keys.length
  }

  // Sparse multi-field tables waste pointer slots in dense columns; keep row objects when
  // 4+ fields are configured and average column occupancy is below 50%.
  if (
    canUseColumns &&
    numCols >= 4 &&
    rows.length > 0 &&
    populatedCells * 2 < numCols * rows.length
  ) {
    canUseColumns = false
  }

  if (canUseColumns) {
    const columns: unknown[][] = new Array(numCols)
    for (let c = 0; c < numCols; c++) columns[c] = new Array(rows.length)
    const missing =
      missingCount > 0 ? new Uint8Array((rows.length + 7) >> 3) : undefined
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (row === undefined) {
        missing![i >> 3] |= 1 << (i & 7)
        continue
      }
      for (let c = 0; c < numCols; c++) {
        const f = ordered[c]
        columns[c][i] = Object.hasOwn(row, f) ? row[f] : undefined
      }
    }
    const layout: StoredFieldsLayout =
      missing !== undefined
        ? { kind: 'columns', fields: ordered, columns, missing }
        : { kind: 'columns', fields: ordered, columns }
    const safe = isProtoSafeList(ordered)
    multiMeta.set(layout, {
      protoSafe: safe,
      hasScore: ordered.includes('score'),
      exposed: false,
    })
    return layout
  }

  const layout: StoredFieldsLayout = { kind: 'multi', rows }
  // Rows contain keys outside `storeFields`, so do not restrict copies to `fastFields`.
  multiMeta.set(layout, computeMultiMeta(rows))
  return layout
}

/** @testonly */
export function storedFieldsToWireRows(
  layout: StoredFieldsLayout,
  nextId: number,
): (Record<string, unknown> | undefined)[] {
  if (layout.kind === 'multi') {
    return layout.rows.length >= nextId
      ? layout.rows
      : layout.rows.concat(new Array(nextId - layout.rows.length))
  }
  const rows: (Record<string, unknown> | undefined)[] = new Array(nextId)
  if (layout.kind === 'none') return rows
  for (let i = 0; i < nextId; i++) rows[i] = readStoredFields(layout, i)
  return rows
}
