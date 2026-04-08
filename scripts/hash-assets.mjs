#!/usr/bin/env node
/**
 * Content-hashes runtime-fetched assets and emits a manifest mapping
 * logical paths → hashed paths. Brotli-compresses .wasm/.pack assets so
 * the client decompresses them via brotli-wasm into OPFS.
 *
 * Run before vite build. Compression is cached: if the hashed .br already
 * exists (content unchanged), it's reused. Stale hashed/.br files from
 * previous builds are removed.
 */
import { readFileSync, writeFileSync, readdirSync, copyFileSync, unlinkSync, statSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, basename, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const brotliPromise = require('brotli-wasm')

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const brotli = await brotliPromise

const ASSETS = {
  '/wasm/verilator_bin.wasm':            'public/wasm/verilator_bin.wasm',
  '/wasm/verilator_bin.data':            'public/wasm/verilator_bin.data',
  '/wasm/sysroot-libs.bin':              'public/wasm/sysroot-libs.bin',
  '/wasm/llvm-box.wasm':                 'public/wasm/llvm-box.wasm',
  '/emception/binaryen/binaryen-box.wasm': 'public/emception/binaryen/binaryen-box.wasm',
  '/emception/wasm-package/wasm-package.wasm': 'public/emception/wasm-package/wasm-package.wasm',
  '/emception/packages/emscripten.pack': 'public/emception/packages/emscripten.pack',
  '/emception/packages/wasm.pack':       'public/emception/packages/wasm.pack',
}

const shouldCompress = (logical) => logical.endsWith('.wasm') || logical.endsWith('.pack')

function hashFile(p) {
  const h = createHash('sha256')
  h.update(readFileSync(p))
  return h.digest('hex').slice(0, 10)
}

function insertHash(p, hash) {
  const dir = dirname(p)
  const ext = extname(p)
  const base = basename(p, ext)
  return join(dir, `${base}.${hash}${ext}`)
}

// Pass 1: compute hashed names + (re)create artifacts as needed
const manifest = {}
const keepBasenames = new Set()
for (const [logical, srcRel] of Object.entries(ASSETS)) {
  const abs = join(root, srcRel)
  try { statSync(abs) } catch {
    console.warn(`hash-assets: missing ${srcRel}, skipping`)
    continue
  }
  const hash = hashFile(abs)
  const hashedRel = insertHash(srcRel, hash)
  const hashedAbs = join(root, hashedRel)
  mkdirSync(dirname(hashedAbs), { recursive: true })

  if (shouldCompress(logical)) {
    const compressedAbs = hashedAbs + '.br'
    if (!existsSync(compressedAbs)) {
      const raw = readFileSync(abs)
      const t0 = Date.now()
      const compressed = brotli.compress(raw, { quality: 9 })
      writeFileSync(compressedAbs, compressed)
      const ms = Date.now() - t0
      const ratio = ((compressed.length / raw.length) * 100).toFixed(1)
      console.log(`  br ${basename(compressedAbs)}: ${(raw.length / 1048576).toFixed(1)}MB → ${(compressed.length / 1048576).toFixed(1)}MB (${ratio}%, ${(ms / 1000).toFixed(1)}s)`)
    }

    const compressedSize = statSync(compressedAbs).size
    // Workers Assets caps individual files at 25MB. Split anything larger so
    // every part can ride the assets binding (no R2).
    const PART_LIMIT = 24 * 1024 * 1024
    const baseUrl = insertHash(logical, hash) + '.br'
    if (compressedSize > PART_LIMIT) {
      const data = readFileSync(compressedAbs)
      const parts = []
      const numParts = Math.ceil(data.length / PART_LIMIT)
      const partSize = Math.ceil(data.length / numParts)
      for (let i = 0; i < numParts; i++) {
        const start = i * partSize
        const end = Math.min(start + partSize, data.length)
        const partAbs = `${compressedAbs}.${i}`
        if (!existsSync(partAbs)) writeFileSync(partAbs, data.subarray(start, end))
        parts.push(`${baseUrl}.${i}`)
        keepBasenames.add(basename(partAbs))
      }
      manifest[logical] = { url: baseUrl, size: compressedSize, parts }
      console.log(`  split ${basename(compressedAbs)} into ${numParts} parts of ~${(partSize / 1048576).toFixed(1)}MB`)
    } else {
      manifest[logical] = { url: baseUrl, size: compressedSize }
    }
    keepBasenames.add(basename(compressedAbs))
  } else {
    if (!existsSync(hashedAbs)) copyFileSync(abs, hashedAbs)
    manifest[logical] = {
      url: insertHash(logical, hash),
      size: statSync(hashedAbs).size,
    }
    keepBasenames.add(basename(hashedAbs))
  }
}

// Pass 2: remove stale hashed/.br/.br.N files
const HASH_RE = /\.[a-f0-9]{10}\.(wasm|data|bin|pack)(\.br)?(\.\d+)?$/
const hashedDirs = new Set(Object.values(ASSETS).map(s => dirname(join(root, s))))
for (const dir of hashedDirs) {
  let entries
  try { entries = readdirSync(dir) } catch { continue }
  for (const entry of entries) {
    if (HASH_RE.test(entry) && !keepBasenames.has(entry)) {
      try { unlinkSync(join(dir, entry)) } catch { /* ignore */ }
    }
  }
}

const outDir = join(root, 'src/wasm-bundle')
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'asset-urls.json'), JSON.stringify(manifest, null, 2))
console.log(`Hashed ${Object.keys(manifest).length} assets`)
