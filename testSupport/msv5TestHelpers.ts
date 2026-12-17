import { validateFrozenSnapshot, type FrozenSnapshot } from '../src/binaryStructures'
import { invalidFrozenIndex } from '../src/frozenErrors'
import { crc32Buffer } from '../src/binaryIo'
import { BINARY_MAGIC_V5 } from '../src/msv5/binaryMsv5Constants'
import { readMsv5SnapshotCompressionMeta } from '../src/msv5/binaryMsv5ContainerShared'
import {
  decodeFrozenSnapshotMsv5 as decodeFrozenSnapshot,
  decodeFrozenSnapshotMsv5Async as decodeFrozenSnapshotAsync,
} from '../src/msv5/binaryMsv5Decode'
import { encodeFrozenSnapshotMsv5Packed } from '../src/msv5/binaryMsv5EncodePacked'
import { encodeFrozenSnapshotMsv5PackedBrowser } from '../src/msv5/binaryMsv5EncodeBrowser'
import type { BinaryCompression, BrowserBinaryCompression } from '../src/searchTypes'

export {
  BINARY_MAGIC_V5,
  crc32Buffer,
  decodeFrozenSnapshot,
  decodeFrozenSnapshotAsync,
  readMsv5SnapshotCompressionMeta,
  validateFrozenSnapshot,
}

export function encodeFrozenSnapshot(
  snap: FrozenSnapshot,
  compression?: BinaryCompression,
): Buffer {
  if (snap.packedTermIndex == null) {
    throw invalidFrozenIndex('packedTermIndex is required for binary encode')
  }
  return encodeFrozenSnapshotMsv5Packed(snap, snap.packedTermIndex, compression)
}

export const encodeFrozenSnapshotMsv5 = encodeFrozenSnapshot

export function encodeFrozenSnapshotMsv5Browser(
  snap: FrozenSnapshot,
  compression?: BrowserBinaryCompression,
): Promise<Uint8Array> {
  if (snap.packedTermIndex == null) {
    throw invalidFrozenIndex('packedTermIndex is required for binary encode')
  }
  return encodeFrozenSnapshotMsv5PackedBrowser(
    snap,
    snap.packedTermIndex,
    compression,
  )
}
