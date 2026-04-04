/**
 * Integration test: Run Verilator WASM on counter.v and verify C++ output.
 */

import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const WASM_DIR = join(ROOT, 'public', 'wasm')

// Load the Emscripten-generated module
const jsCode = readFileSync(join(WASM_DIR, 'verilator_bin.js'), 'utf8')
const factory = new Function('require', '__dirname', '__filename',
  jsCode + '\nreturn createVerilatorModule;'
)(
  (await import('module')).createRequire(join(WASM_DIR, 'verilator_bin.js')),
  WASM_DIR,
  join(WASM_DIR, 'verilator_bin.js'),
)

process.chdir(WASM_DIR)

let stdout = ''
let stderr = ''

const module = await factory({
  noInitialRun: true,
  print: (text) => { stdout += text + '\n' },
  printErr: (text) => { stderr += text + '\n' },
})

const FS = module.FS

// Write counter.v to MEMFS
const counterV = readFileSync(join(ROOT, 'public', 'examples', 'counter.v'), 'utf8')

try { FS.mkdir('/work') } catch {}
try { FS.mkdir('/work/obj') } catch {}
FS.writeFile('/work/counter.v', counterV)

console.log('--- Running Verilator on counter.v ---')

try {
  module.callMain([
    '--cc',
    '--Mdir', '/work/obj',
    '--no-timing',
    '--trace',
    '/work/counter.v',
  ])
} catch (e) {
  // exit(0) throws with EXIT_RUNTIME=0
  if (e.status !== undefined && e.status !== 0) {
    console.error('Verilator failed with status', e.status)
    console.error(stderr)
    process.exit(1)
  }
}

// List output files
const objFiles = FS.readdir('/work/obj').filter(f => f !== '.' && f !== '..')
console.log(`\nGenerated ${objFiles.length} files:`)
for (const f of objFiles) {
  const content = FS.readFile(`/work/obj/${f}`, { encoding: 'utf8' })
  console.log(`  ${f} (${content.length} bytes)`)
}

// Verify key files exist
const expectedFiles = ['Vcounter.h', 'Vcounter.cpp', 'Vcounter___024root.h']
const missing = expectedFiles.filter(f => !objFiles.includes(f))
if (missing.length > 0) {
  console.error(`\nMISSING expected files: ${missing.join(', ')}`)
  process.exit(1)
}

console.log('\n--- SUCCESS: Verilator transpiled counter.v to C++ ---')

if (stderr) {
  console.log('\nWarnings/Info:')
  console.log(stderr.trim())
}
