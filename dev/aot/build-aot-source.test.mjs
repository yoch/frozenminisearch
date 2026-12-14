import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { buildAotSource } = require('../../scripts/build-aot-source.cjs')

const HEADER_RE = /^\/\/ Generated from src\/index\.ts by `bun (?:build|compile) --library` \(Bun \d+\.\d+\.\d+[^)]*\)\. Do not edit\.$/

function makeMockBun (dir, { revision, buildHelp = '', compileHelp = '', onRun }) {
  const logFile = join(dir, 'invocations.log')
  const binPath = join(dir, 'mock-bun')
  const script = `#!/usr/bin/env node
const { appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n')
if (args[0] === '--revision') {
  console.log(${JSON.stringify(revision)})
  process.exit(0)
}
if (args[0] === 'build' && args[1] === '--help') {
  console.log(${JSON.stringify(buildHelp)})
  process.exit(0)
}
if (args[0] === 'compile' && args[1] === '--help') {
  console.log(${JSON.stringify(compileHelp)})
  process.exit(0)
}
const outIdx = args.indexOf('--outdir')
const outDir = outIdx >= 0 ? args[outIdx + 1] : null
;(${onRun.toString()})(args, outDir, { writeFileSync, join })
`
  writeFileSync(binPath, script)
  chmodSync(binPath, 0o755)
  return {
    binPath,
    readLog: () =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [],
  }
}

test('buildAotSource uses `bun build --library` when supported (Bun 1.5+)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fms-aot-test-build-'))
  try {
    const mock = makeMockBun(dir, {
      revision: '1.5.0-canary.1+83f125802',
      buildHelp: '  --library   Build a package to publish',
      compileHelp: '  --no-aot    Bundle JS',
      onRun: (args, outDir, { writeFileSync, join }) => {
        if (args[0] !== 'build' || !args.includes('--library')) process.exit(2)
        writeFileSync(join(outDir, 'index.aot.ts'), 'export class FrozenMiniSearch {}\n')
      },
    })
    const ok = buildAotSource({ root: dir, bun: mock.binPath })
    assert.equal(ok, true)
    const content = readFileSync(join(dir, 'dist', 'aot', 'index.aot.ts'), 'utf8')
    const header = content.split('\n', 1)[0]
    assert.equal(header, '// Generated from src/index.ts by `bun build --library` (Bun 1.5.0-canary.1+83f125802). Do not edit.')
    assert.match(header, HEADER_RE)
    assert.equal(existsSync(join(dir, 'dist', 'aot', 'index.require.cjs')), true)
    const calls = mock.readLog()
    assert.equal(calls.some((c) => c[0] === 'compile'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildAotSource falls back to `bun compile --no-script --library` on Bun 1.4.x canaries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fms-aot-test-compile-'))
  try {
    const mock = makeMockBun(dir, {
      revision: '1.4.6-canary.1+d82a8a7b9',
      buildHelp: '  --compile   Generate executable',
      compileHelp: '  --library   Build a package to publish',
      onRun: (args, outDir, { writeFileSync, join }) => {
        if (args[0] !== 'compile' || !args.includes('--no-script') || !args.includes('--library')) {
          process.exit(2)
        }
        writeFileSync(join(outDir, 'index.aot.ts'), 'export class FrozenMiniSearch {}\n')
      },
    })
    const ok = buildAotSource({ root: dir, bun: mock.binPath })
    assert.equal(ok, true)
    const header = readFileSync(join(dir, 'dist', 'aot', 'index.aot.ts'), 'utf8').split('\n', 1)[0]
    assert.equal(header, '// Generated from src/index.ts by `bun compile --library` (Bun 1.4.6-canary.1+d82a8a7b9). Do not edit.')
    assert.match(header, HEADER_RE)
    assert.equal(existsSync(join(dir, 'dist', 'aot', 'index.require.cjs')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildAotSource fails cleanly when Bun lacks --library (e.g. Bun 1.4.5 stable)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fms-aot-test-nolib-'))
  try {
    const mock = makeMockBun(dir, {
      revision: '1.4.5+a7733435c',
      buildHelp: '  --compile   Generate executable',
      compileHelp: 'error: unknown command',
      onRun: () => process.exit(99),
    })
    const ok = buildAotSource({ root: dir, bun: mock.binPath })
    assert.equal(ok, false)
    assert.equal(existsSync(join(dir, 'dist', 'aot', 'index.aot.ts')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildAotSource fails without fallback when `bun build --library` fails compilation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fms-aot-test-fail-'))
  try {
    const mock = makeMockBun(dir, {
      revision: '1.5.0-canary.1+83f125802',
      buildHelp: '  --library   Build a package to publish',
      compileHelp: '  --library   Legacy',
      onRun: () => {
        process.stderr.write('simulated TS2322 compilation error\n')
        process.exit(1)
      },
    })
    const ok = buildAotSource({ root: dir, bun: mock.binPath })
    assert.equal(ok, false)
    assert.equal(existsSync(join(dir, 'dist', 'aot', 'index.aot.ts')), false)
    // Must not fall back to `bun compile` after a real compilation error.
    const calls = mock.readLog()
    assert.equal(calls.some((c) => c[0] === 'compile'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
