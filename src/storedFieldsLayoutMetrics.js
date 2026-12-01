// Runtime JS on purpose: dist benchmark harnesses import this from plain Node
// (package engine >=20), so this cannot depend on a TS loader.
/** @typedef {import('./storedFieldsLayout.ts').StoredFieldsLayout} StoredFieldsLayout */

/**
 * @param {StoredFieldsLayout} layout
 * @returns {number}
 */
export function storedFieldsJsonBytes(layout) {
  if (layout.kind === 'none') return 0
  if (layout.kind === 'multi') {
    let total = 0
    for (const row of layout.rows) {
      if (row != null) total += JSON.stringify(row).length
    }
    return total
  }
  if (layout.kind === 'columns') {
    const { fields, columns, missing } = layout
    const n = columns[0]?.length ?? 0
    let total = 0
    for (let i = 0; i < n; i++) {
      if (missing !== undefined && (missing[i >> 3] & (1 << (i & 7))) !== 0) {
        continue
      }
      let rowLen = 2 // '{}'
      let first = true
      for (let c = 0; c < fields.length; c++) {
        const value = columns[c][i]
        if (value !== undefined) {
          const vJson = JSON.stringify(value)
          if (vJson !== undefined) {
            rowLen +=
              (first ? 0 : 1) +
              JSON.stringify(fields[c]).length +
              1 +
              vJson.length
            first = false
          }
        }
      }
      total += rowLen
    }
    return total
  }

  let total = 0
  const { field, values } = layout
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value !== undefined) total += JSON.stringify({ [field]: value }).length
  }
  return total
}

/**
 * @param {StoredFieldsLayout} layout
 * @returns {number}
 */
export function storedFieldsSlotCount(layout) {
  if (layout.kind === 'none') return 0
  if (layout.kind === 'single') return layout.values.length
  if (layout.kind === 'columns') return layout.columns[0]?.length ?? 0
  return layout.rows.length
}
