#!/usr/bin/env node
/**
 * Emit dist/aot/index.aot.ts, the typed single-file source behind the "aot" export
 * condition, and dist/aot/index.require.cjs, which gives `require` the same shape as
 * dist/cjs/index.require.cjs (the class, with the named exports attached). `bun build --compile --aot` selects that condition by itself, so Bun AOT
 * consumers compile the library with its types; every other consumer keeps dist/es and
 * dist/cjs. Only index.aot.ts is kept from `bun build --library` (or `bun compile --library`
 * on earlier Bun 1.4.x canaries): its index.js, .d.ts
 * files and package.json duplicate what Rollup and the root package.json already ship.
 */
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { cjsWrapper } = require('./cjsWrapper.cjs')

function buildAotSource ({ root = join(__dirname, '..'), bun = 'bun' } = {}) {
  const outFile = join(root, 'dist', 'aot', 'index.aot.ts')
  const libraryDir = mkdtempSync(join(tmpdir(), 'fms-aot-library-'))

  try {
    let bunVersion
    try {
      bunVersion = execFileSync(bun, ['--revision'], { encoding: 'utf8' }).trim()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      console.error('build-aot-source: bun not found on PATH. The build needs Bun to emit dist/aot/index.aot.ts (the "aot" export target), as make lint needs it for bun check: https://bun.com/docs/installation')
      return false
    }
    const hasLibraryFlag = (subcommand) => {
      const help = spawnSync(bun, [subcommand, '--help'], { encoding: 'utf8' })
      return /--library\b/.test(`${help.stdout}${help.stderr}`)
    }
    let libraryCommand
    let libraryArgs
    if (hasLibraryFlag('build')) {
      libraryCommand = 'bun build --library'
      libraryArgs = ['build', '--library', 'src/index.ts', '--outdir', libraryDir]
    } else if (hasLibraryFlag('compile')) {
      libraryCommand = 'bun compile --library'
      libraryArgs = ['compile', '--no-script', '--library', 'src/index.ts', '--outdir', libraryDir]
    } else {
      console.error(`build-aot-source: Bun ${bunVersion} has no \`bun build --library\`. Install a Bun that has --aot (a canary for now: bun upgrade --canary).`)
      return false
    }
    try {
      execFileSync(bun, libraryArgs, {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
      })
    } catch (error) {
      process.stderr.write(`${error.stdout ?? ''}${error.stderr ?? ''}`)
      console.error(`build-aot-source: ${libraryCommand} failed`)
      return false
    }
    const source = readFileSync(join(libraryDir, 'index.aot.ts'), 'utf8')
    const contents = `// Generated from src/index.ts by \`${libraryCommand}\` (Bun ${bunVersion}). Do not edit.\n${source}`
    mkdirSync(join(root, 'dist', 'aot'), { recursive: true })
    writeFileSync(outFile, contents)
    writeFileSync(join(root, 'dist', 'aot', 'index.require.cjs'), cjsWrapper('./index.aot.ts'))
    console.log(`build-aot-source: dist/aot/index.aot.ts (${(Buffer.byteLength(contents) / 1024).toFixed(0)} KiB, Bun ${bunVersion}) and index.require.cjs`)
    return true
  } finally {
    rmSync(libraryDir, { recursive: true, force: true })
  }
}

module.exports = { buildAotSource }

if (require.main === module) {
  if (!buildAotSource()) process.exitCode = 1
}
