#!/usr/bin/env node
/**
 * Concatenates sysroot .a libs into a single sysroot-libs.bin and emits a
 * sysroot-libs.json manifest with byte offsets/lengths. Run before vite build.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const srcDir = join(root, 'public/wasm/sysroot-lib')
const outBin = join(root, 'public/wasm/sysroot-libs.bin')
const outJson = join(root, 'src/wasm-bundle/sysroot-libs.json')

const names = readdirSync(srcDir)
  .filter(n => n.endsWith('.a'))
  .sort()

const parts = []
const manifest = { totalSize: 0, files: {} }
let offset = 0
for (const name of names) {
  const data = readFileSync(join(srcDir, name))
  parts.push(data)
  manifest.files[name] = { offset, length: data.length }
  offset += data.length
}
manifest.totalSize = offset

writeFileSync(outBin, Buffer.concat(parts))
writeFileSync(outJson, JSON.stringify(manifest))
console.log(`Bundled ${names.length} libs → ${outBin} (${(offset / 1048576).toFixed(2)} MB)`)
