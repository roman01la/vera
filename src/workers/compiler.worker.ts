/**
 * Emception Compiler Worker
 *
 * Runs in a dedicated Web Worker to avoid blocking the main thread.
 * Loads Emception's WASM-compiled LLVM toolchain (clang + wasm-ld)
 * and uses it to compile C++ source files into a standalone .wasm binary.
 *
 * Message protocol:
 *   Main -> Worker:
 *     { type: 'compile', files: CppFile[], flags?: string[] }
 *
 *   Worker -> Main:
 *     { type: 'ready' }
 *     { type: 'progress', stage: string, message: string }
 *     { type: 'compiled', wasmBytes: ArrayBuffer }
 *     { type: 'error', message: string, details?: string }
 */

// ---- Types ----

interface CppFile {
  path: string
  content: string
}

interface CompileMessage {
  type: 'compile'
  files: CppFile[]
  flags?: string[]
  mode?: 'debug' | 'release'  // debug = VCD tracing, release = max speed
  threads?: number  // Number of simulation threads (0 = single-threaded)
}

type WorkerMessage = CompileMessage

// ---- Emception Tool Interfaces ----
// These match the shape of Emception's EmProcess-based tools.
// When real Emception artifacts are available, these are backed by
// actual WASM modules. In stub mode, they simulate the behavior.

interface ToolExecResult {
  returncode: number
  stdout: string
  stderr: string
}

interface EmceptionTool {
  exec(args: string[], opts?: Record<string, unknown>): ToolExecResult
  running: boolean
}

interface EmceptionFS {
  mkdirTree(path: string): void
  writeFile(path: string, data: string | Uint8Array): void
  readFile(path: string, opts?: { encoding?: string }): Uint8Array | string
  unlink(path: string): void
  analyzePath(path: string): { exists: boolean }
}

// ---- State ----

let initialized = false
let fileSystem: EmceptionFS | null = null
let clangTool: EmceptionTool | null = null
let ldTool: EmceptionTool | null = null
let wasmOptTool: EmceptionTool | null = null

// Whether we're using real Emception or the stub
let usingStub = false

// Parallel compilation pool
const PARALLEL_WORKERS = navigator.hardwareConcurrency ? Math.min(navigator.hardwareConcurrency, 4) : 2
let clangWorkers: Worker[] = []
let clangWorkersReady = false

async function initClangPool(): Promise<void> {
  if (clangWorkers.length > 0) return

  const origin = self.location.origin
  const workerPromises: Promise<void>[] = []

  for (let i = 0; i < PARALLEL_WORKERS; i++) {
    const w = new Worker(
      new URL('./clang-worker.ts', import.meta.url),
      { type: 'module' },
    )
    clangWorkers.push(w)
    workerPromises.push(new Promise<void>((resolve, reject) => {
      const handler = (e: MessageEvent) => {
        if (e.data.type === 'ready') {
          w.removeEventListener('message', handler)
          resolve()
        } else if (e.data.type === 'error' && e.data.id === 'init') {
          w.removeEventListener('message', handler)
          reject(new Error(e.data.message))
        }
      }
      w.addEventListener('message', handler)
    }))
    w.postMessage({ type: 'init', origin })
  }

  await Promise.all(workerPromises)
  clangWorkersReady = true
  postProgress('init', `Parallel compiler pool ready (${PARALLEL_WORKERS} workers)`)
}

function compileFileParallel(
  worker: Worker,
  id: string,
  cppPath: string,
  objPath: string,
  flags: string[],
  fileContents: Record<string, string | Uint8Array>,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const handler = (e: MessageEvent) => {
      if (e.data.id !== id) return
      worker.removeEventListener('message', handler)
      if (e.data.type === 'compiled') {
        resolve(new Uint8Array(e.data.objData))
      } else {
        reject(new Error(e.data.details || e.data.message))
      }
    }
    worker.addEventListener('message', handler)
    worker.postMessage({ type: 'compile', id, cppPath, objPath, flags, fileContents })
  })
}

// ---- Progress reporting ----

function postProgress(stage: string, message: string): void {
  self.postMessage({ type: 'progress', stage, message })
}

function postError(message: string, details?: string): void {
  self.postMessage({ type: 'error', message, details })
}

// ---- Stub filesystem for development without Emception artifacts ----

class StubFS implements EmceptionFS {
  private files = new Map<string, string | Uint8Array>()
  private dirs = new Set<string>(['/'])

  mkdirTree(path: string): void {
    const parts = path.split('/').filter(Boolean)
    let current = ''
    for (const part of parts) {
      current += '/' + part
      this.dirs.add(current)
    }
  }

  writeFile(path: string, data: string | Uint8Array): void {
    const dir = path.substring(0, path.lastIndexOf('/'))
    if (dir) this.mkdirTree(dir)
    this.files.set(path, data)
  }

  readFile(path: string, opts?: { encoding?: string }): Uint8Array | string {
    const data = this.files.get(path)
    if (data === undefined) {
      throw new Error(`ENOENT: ${path}`)
    }
    if (opts?.encoding === 'utf8' && data instanceof Uint8Array) {
      return new TextDecoder().decode(data)
    }
    if (!opts?.encoding && typeof data === 'string') {
      return new TextEncoder().encode(data)
    }
    return data
  }

  unlink(path: string): void {
    this.files.delete(path)
  }

  analyzePath(path: string): { exists: boolean } {
    return { exists: this.files.has(path) || this.dirs.has(path) }
  }
}

// ---- Stub tool that simulates clang/ld ----

class StubTool implements EmceptionTool {
  running = false
  private name: string

  constructor(name: string) {
    this.name = name
  }

  exec(args: string[], _opts?: Record<string, unknown>): ToolExecResult {
    this.running = true
    try {
      // In stub mode, we simulate success and log the command
      const cmd = args.join(' ')
      console.log(`[StubTool:${this.name}] ${cmd}`)

      return {
        returncode: 0,
        stdout: '',
        stderr: `[stub] ${this.name}: simulated execution of: ${cmd}`,
      }
    } finally {
      this.running = false
    }
  }
}

// ---- Initialization ----

let initPromise: Promise<void> | null = null

async function initEmception(): Promise<void> {
  if (initialized) return
  if (initPromise) return initPromise

  initPromise = doInit()
  return initPromise
}

async function doInit(): Promise<void> {
  postProgress('init', 'Checking for Emception artifacts...')

  // Try to load real Emception artifacts from /emception/
  const artifactsAvailable = await checkEmceptionArtifacts()

  if (artifactsAvailable) {
    postProgress('init', 'Loading Emception WASM modules...')
    await loadRealEmception()
  } else {
    postProgress('init', 'Emception artifacts not found — using stub mode')
    console.warn(
      '[compiler.worker] Emception WASM artifacts not found in /emception/. ' +
      'Running in stub mode. Run scripts/fetch-emception.sh to build/fetch artifacts.'
    )
    loadStubEmception()
  }

  // Write Verilator runtime files to the virtual filesystem.
  // These are imported as constants to avoid a dynamic import in the worker.
  postProgress('init', 'Writing Verilator runtime to virtual filesystem...')
  await writeVerilatorRuntime()

  initialized = true
  self.postMessage({ type: 'ready' })
}

async function checkEmceptionArtifacts(): Promise<boolean> {
  try {
    // Check if the FileSystem module exists by attempting a HEAD request
    const resp = await fetch('/emception/FileSystem.mjs', { method: 'HEAD' })
    return resp.ok
  } catch {
    return false
  }
}

async function loadRealEmception(): Promise<void> {
  // Load the real Emception toolchain:
  //   1. Create a shared FileSystem (backed by wasm-package + brotli for unpacking)
  //   2. Set up lazy-loaded filesystem packs (cpython, emscripten, wasm)
  //   3. Preload the wasm sysroot pack (contains .wasm binaries for llvm-box, binaryen-box)
  //   4. Create LlvmBoxProcess and BinaryenBoxProcess sharing the filesystem
  //
  // The Emception classes use the AsyncInitializable mixin — constructors return
  // thenables and must be awaited.

  try {
    // Cache large assets (packs, WASM binaries) using the Cache API.
    // These are immutable build artifacts — safe to cache indefinitely.
    // Serve large assets from OPFS, smaller ones from Cache API
    const { opfsRead } = await import('../lib/opfs-store')
    const CACHE_NAME = 'vera-emception-v1'
    const origFetch = globalThis.fetch
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (rawUrl.includes('.pack') || rawUrl.includes('.wasm')) {
        // Try OPFS first (for large files)
        const urlObj = new URL(rawUrl, self.location.origin)
        const opfsResponse = await opfsRead(urlObj.pathname)
        if (opfsResponse) return opfsResponse

        // Then Cache API (for smaller files)
        const cache = await caches.open(CACHE_NAME)
        const cached = await cache.match(urlObj.href)
        if (cached) return cached

        // Fall through to network
        const response = await origFetch(input, init)
        if (response.ok) {
          cache.put(urlObj.href, response.clone())
        }
        return response
      }
      return origFetch(input, init)
    }

    const origin = self.location.origin
    const [FileSystemModule, LlvmBoxModule, BinaryenBoxModule]: [any, any, any] = // eslint-disable-line
      await Promise.all([
        import(/* @vite-ignore */ `${origin}/emception/FileSystem.mjs`),
        import(/* @vite-ignore */ `${origin}/emception/LlvmBoxProcess.mjs`),
        import(/* @vite-ignore */ `${origin}/emception/BinaryenBoxProcess.mjs`),
      ])

    const FileSystemClass = FileSystemModule.default
    const LlvmBoxProcessClass = LlvmBoxModule.default
    const BinaryenBoxProcessClass = BinaryenBoxModule.default

    // Step 1: Create the shared virtual filesystem
    postProgress('init', 'Initializing Emception virtual filesystem...')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const emFS: any = await new FileSystemClass()

    // Step 2: Set up lazy-loaded pack folders
    // Pack URLs use .pack extension — the Vite middleware serves the pre-compressed
    // .pack.br files with Content-Encoding: br, so the browser decompresses transparently.
    const packUrls: Record<string, string> = {
      emscripten: '/emception/packages/emscripten.pack',
      wasm: '/emception/packages/wasm.pack',
    }

    emFS.mkdirTree('/lazy')
    for (const [name, url] of Object.entries(packUrls)) {
      emFS.cachedLazyFolder(`/lazy/${name}`, url, 0o777, `/lazy/${name}`)
    }

    // Step 3: Create symlinks matching Emception's expected layout
    emFS.symlink('/lazy/emscripten', '/emscripten')
    emFS.symlink('/lazy/wasm', '/wasm')

    // Step 4: Preload packs
    // - wasm pack: contains llvm-box.wasm and binaryen-box.wasm
    // - emscripten pack: contains emcc.py, sysroot headers/libs, cache
    // - cpython pack: contains Python stdlib needed by emcc
    postProgress('init', 'Preloading WASM sysroot pack...')
    await emFS.preloadLazy('/lazy/wasm')
    // Emscripten pack is lazy-loaded on first access during compilation.
    // We store the optimized sysroot libs to write AFTER the pack loads.
    postProgress('init', 'Loading optimized sysroot libraries...')
    const optimizedLibs: Array<{ name: string; data: Uint8Array }> = []
    const libNames = ['libc.a', 'libc++.a', 'libc++abi.a', 'libcompiler_rt.a', 'libdlmalloc.a']
    await Promise.all(libNames.map(async (name) => {
      try {
        const resp = await fetch(`/wasm/sysroot-lib/${name}`)
        if (resp.ok) {
          optimizedLibs.push({ name, data: new Uint8Array(await resp.arrayBuffer()) })
        }
      } catch { /* non-fatal */ }
    }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(self as any).__optimizedLibs = optimizedLibs

    // Create /working directory for compilation
    emFS.mkdirTree('/working')

    // Write tool stubs to /usr/bin (Emscripten checks their existence)
    emFS.mkdirTree('/usr/bin')
    const toolBins = [
      '/usr/bin/clang', '/usr/bin/clang++',
      '/usr/bin/wasm-ld', '/usr/bin/lld', '/usr/bin/llc',
      '/usr/bin/llvm-ar', '/usr/bin/llvm-nm', '/usr/bin/llvm-objcopy',
      '/usr/bin/wasm-opt', '/usr/bin/wasm-as',
    ]
    for (const tool of toolBins) {
      emFS.writeFile(tool, '')
    }

    // Step 5: Create tool processes — direct clang + wasm-ld (no emcc/Python needed).
    postProgress('init', 'Loading LLVM toolchain...')

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const processConfig: any = {
      FS: emFS.FS,
      onrunprocess: () => ({ returncode: 1, stdout: '', stderr: 'Sub-process not supported' }),
    }

    // Load LLVM 19 WASM binary via fetch (bypasses virtual FS issues)
    let llvmWasmBinary: Uint8Array | undefined
    let binaryenWasmBinary: Uint8Array | undefined
    try {
      const [llvmResp, binResp] = await Promise.all([
        fetch('/wasm/llvm-box.wasm'),
        fetch('/wasm/binaryen-box.wasm'),
      ])
      if (llvmResp.ok) llvmWasmBinary = new Uint8Array(await llvmResp.arrayBuffer())
      if (binResp.ok) binaryenWasmBinary = new Uint8Array(await binResp.arrayBuffer())
    } catch { /* fall back to pack version */ }

    const llvm = await new LlvmBoxProcessClass({
      ...processConfig,
      ...(llvmWasmBinary ? { wasmBinary: llvmWasmBinary } : {}),
    })

    postProgress('init', 'Loading Binaryen...')
    const binaryen = await new BinaryenBoxProcessClass({
      ...processConfig,
      ...(binaryenWasmBinary ? { wasmBinary: binaryenWasmBinary } : {}),
    })

    fileSystem = emFS as EmceptionFS
    clangTool = llvm as EmceptionTool
    ldTool = llvm as EmceptionTool
    wasmOptTool = binaryen as EmceptionTool

    usingStub = false
    postProgress('init', 'Emception loaded successfully')

    // Initialize parallel compilation pool in background
    initClangPool().catch((err) => {
      postProgress('init', `Parallel pool failed (using sequential): ${err}`)
    })
  } catch (err) {
    const errMsg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err)
    console.error('[compiler.worker] Failed to load Emception:', errMsg)
    postProgress('init', `Failed to load Emception — falling back to stub mode: ${errMsg}`)
    // Force-send error to main thread — bypasses prewarm suppression
    self.postMessage({ type: 'progress', stage: 'init', message: `EMCEPTION INIT ERROR: ${errMsg.substring(0, 500)}` })
    loadStubEmception()
  }
}

function loadStubEmception(): void {
  fileSystem = new StubFS()
  clangTool = new StubTool('clang')
  ldTool = new StubTool('wasm-ld')
  wasmOptTool = new StubTool('wasm-opt')
  usingStub = true
}

/** Write Verilator runtime headers to the virtual filesystem.
 * Fetches the real headers from the bundled JSON to ensure full compatibility. */
async function writeVerilatorRuntime(): Promise<void> {
  if (!fileSystem) return

  fileSystem.mkdirTree('/verilator/include')

  // Try to load the real bundled headers
  try {
    const resp = await fetch('/wasm/verilator-headers.json')
    if (resp.ok) {
      const headers: Record<string, string> = await resp.json()
      for (const [name, content] of Object.entries(headers)) {
        const dir = name.includes('/') ? '/verilator/include/' + name.substring(0, name.lastIndexOf('/')) : null
        if (dir) {
          try { fileSystem.mkdirTree(dir) } catch { /* exists */ }
        }
        fileSystem.writeFile(`/verilator/include/${name}`, content)
      }

      // Write verilated_config.h (not in the bundle — it's generated at build time)
      fileSystem.writeFile('/verilator/include/verilated_config.h', [
        '#ifndef VERILATED_CONFIG_H_',
        '#define VERILATED_CONFIG_H_',
        '#define VERILATOR_PRODUCT "Verilator"',
        '#define VERILATOR_VERSION "5.046"',
        '#define VERILATOR_VERSION_INTEGER 5046000',
        '#define VL_THREADED 0',
        '#define VL_DEBUG 0',
        '#define VL_COVERAGE 0',
        '// VL_USER_STOP_MAYBE and VL_USER_FINISH_MAYBE intentionally NOT defined',
        '// to use the default vl_stop_maybe/vl_finish_maybe from verilated.cpp',
        '#endif',
      ].join('\n'))

      postProgress('init', `Loaded ${Object.keys(headers).length} Verilator runtime headers`)
      return
    }
  } catch {
    // Fall through to stub headers
  }

  postProgress('init', 'Using stub Verilator headers (verilator-headers.json not found)')

  // Fallback: minimal stub headers
  fileSystem.writeFile('/verilator/include/verilated_config.h', [
    '#ifndef VERILATED_CONFIG_H_',
    '#define VERILATED_CONFIG_H_',
    '#define VERILATOR_PRODUCT "Verilator"',
    '#define VERILATOR_VERSION "5.046"',
    '#define VERILATOR_VERSION_INTEGER 5046000',
    '#define VL_THREADED 0',
    '#define VL_DEBUG 0',
    '#define VL_COVERAGE 0',
    '#define VL_USER_STOP_MAYBE',
    '#define VL_USER_FINISH_MAYBE',
    '#endif',
  ].join('\n'))

  // verilated_types.h
  fileSystem.writeFile('/verilator/include/verilated_types.h', [
    '#ifndef VERILATED_TYPES_H_',
    '#define VERILATED_TYPES_H_',
    '#include <cstdint>',
    '#include <string>',
    'using vluint8_t = uint8_t;',
    'using vluint16_t = uint16_t;',
    'using vluint32_t = uint32_t;',
    'using vluint64_t = uint64_t;',
    'using vlsint8_t = int8_t;',
    'using vlsint16_t = int16_t;',
    'using vlsint32_t = int32_t;',
    'using vlsint64_t = int64_t;',
    'using EData = uint32_t;',
    'using WData = uint32_t;',
    'using WDataInP = const WData*;',
    'using WDataOutP = WData*;',
    'using QData = uint64_t;',
    'using IData = uint32_t;',
    'using SData = uint16_t;',
    'using CData = uint8_t;',
    '#endif',
  ].join('\n'))

  // verilated.h — minimal version
  fileSystem.writeFile('/verilator/include/verilated.h', [
    '#ifndef VERILATED_H_',
    '#define VERILATED_H_',
    '#include "verilated_config.h"',
    '#include "verilated_types.h"',
    '#include <cstdio>',
    '#include <cstdlib>',
    '#include <cstring>',
    '#include <string>',
    '#include <memory>',
    '',
    'class VerilatedContext {',
    'public:',
    '    VerilatedContext() = default;',
    '    ~VerilatedContext() = default;',
    '    void commandArgs(int argc, const char** argv) { (void)argc; (void)argv; }',
    '    bool gotFinish() const { return m_gotFinish; }',
    '    void gotFinish(bool f) { m_gotFinish = f; }',
    '    uint64_t time() const { return m_time; }',
    '    void time(uint64_t t) { m_time = t; }',
    '    void timeInc(uint64_t add) { m_time += add; }',
    'private:',
    '    bool m_gotFinish = false;',
    '    uint64_t m_time = 0;',
    '};',
    '',
    'class Verilated final {',
    'public:',
    '    static void commandArgs(int argc, const char** argv) { (void)argc; (void)argv; }',
    '    static void traceEverOn(bool flag) { (void)flag; }',
    '    static bool gotFinish() { return s_gotFinish; }',
    '    static void gotFinish(bool f) { s_gotFinish = f; }',
    'private:',
    '    static bool s_gotFinish;',
    '};',
    '',
    'class VerilatedModule {',
    'public:',
    '    explicit VerilatedModule(const char* n) : m_name(n) {}',
    '    virtual ~VerilatedModule() = default;',
    '    const char* name() const { return m_name.c_str(); }',
    'protected:',
    '    std::string m_name;',
    '};',
    '',
    '#define VL_MODULE(modname) class modname : public VerilatedModule',
    '#define VL_SIG8(name, msb, lsb) CData name',
    '#define VL_SIG16(name, msb, lsb) SData name',
    '#define VL_SIG(name, msb, lsb) IData name',
    '#define VL_SIG64(name, msb, lsb) QData name',
    '#define VL_IN8(name, msb, lsb) CData name',
    '#define VL_IN16(name, msb, lsb) SData name',
    '#define VL_IN(name, msb, lsb) IData name',
    '#define VL_IN64(name, msb, lsb) QData name',
    '#define VL_OUT8(name, msb, lsb) CData name',
    '#define VL_OUT16(name, msb, lsb) SData name',
    '#define VL_OUT(name, msb, lsb) IData name',
    '#define VL_OUT64(name, msb, lsb) QData name',
    '#define VL_ATTR_COLD',
    '#define VL_ATTR_HOT',
    '#define VL_LIKELY(x) (x)',
    '#define VL_UNLIKELY(x) (x)',
    '',
    'inline IData VL_RANDOM_I() { return static_cast<IData>(rand()); }',
    'inline void VL_FINISH_MT(const char*, int) { Verilated::gotFinish(true); }',
    'inline void VL_STOP_MT(const char*, int, bool) { Verilated::gotFinish(true); }',
    '',
    '#endif',
  ].join('\n'))

  // verilated.cpp
  fileSystem.writeFile('/verilator/include/verilated.cpp', [
    '#include "verilated.h"',
    'bool Verilated::s_gotFinish = false;',
  ].join('\n'))

  // verilated_vcd_c.h stub
  fileSystem.writeFile('/verilator/include/verilated_vcd_c.h', [
    '#ifndef VERILATED_VCD_C_H_',
    '#define VERILATED_VCD_C_H_',
    '#include "verilated.h"',
    'class VerilatedVcdC {',
    'public:',
    '    void open(const char*) {}',
    '    void close() {}',
    '    void dump(uint64_t) {}',
    '    void flush() {}',
    '};',
    '#endif',
  ].join('\n'))
}

// ---- Object File Cache ----

/**
 * Fast djb2 hash for cache invalidation.
 * Good enough to detect content changes between compiles.
 */
function hashContent(content: string): string {
  let hash = 5381
  for (let i = 0; i < content.length; i++) {
    hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0
  }
  return hash.toString(36) + '-' + content.length
}

/** Derive a unique .o filename from a .cpp path to avoid basename collisions */
function objPathFor(cppPath: string): string {
  // Replace / with _ to flatten paths: /verilator/include/verilated.cpp → verilator_include_verilated.o
  const flat = cppPath.replace(/^\//, '').replace(/\//g, '_').replace(/\.(cpp|cc|c)$/, '')
  return `/working/${flat}.o`
}

interface ObjCacheEntry {
  contentHash: string
  mode: string
}

const objCache = new Map<string, ObjCacheEntry>()

// ---- Compilation ----

/**
 * Default clang flags. When real Emception is loaded, we target wasm32-unknown-emscripten
 * to match the emscripten sysroot headers/libs. In stub mode we use wasm32-unknown-wasi.
 */
function getClangFlags(): string[] {
  if (usingStub) {
    return [
      '--target=wasm32-unknown-wasi',
      '-std=c++17',
      '-O2',
      '-fno-exceptions',
      '-fno-rtti',
      '-I/verilator/include',
      '-D__wasm__',
      '-DVERILATOR',
    ]
  }
  return [
    '--target=wasm32-unknown-emscripten',
    '-std=c++17',
    '-O2',
    '-fno-exceptions',
    '-I/verilator/include',
    '-isystem', '/emscripten/cache/sysroot/include/c++/v1',
    '-isystem', '/emscripten/cache/sysroot/include/compat',
    '-isystem', '/emscripten/cache/sysroot/include',
    '-D__wasm__',
    '-D__EMSCRIPTEN__',
    '-DVERILATOR',
    '-DVL_IGNORE_UNKNOWN_ARCH',
  ]
}

function getLdFlags(): string[] {
  const flags = [
    '--no-entry',
    '--export-dynamic',
    '-z', 'stack-size=1048576',
    '--initial-memory=67108864',
  ]

  if (!usingStub) {
    // Link against Emscripten sysroot libraries for C++ runtime
    const sysrootLib = '/emscripten/cache/sysroot/lib/wasm32-emscripten'
    flags.push(
      '-L', sysrootLib,
      '-lc', '-lc++', '-lc++abi', '-lcompiler_rt',
      '-ldlmalloc',
      '--allow-undefined',  // Allow remaining Emscripten runtime imports (we stub them)
    )
  } else {
    flags.push('--allow-undefined')
  }

  return flags
}

async function compile(files: CppFile[], extraFlags?: string[], mode: 'debug' | 'release' = 'debug', threads: number = 0): Promise<void> {
  if (!fileSystem || !clangTool || !ldTool) {
    postError('Compiler not initialized')
    return
  }

  try {
    // Step 1: Write source files to virtual filesystem
    postProgress('compile', 'Writing source files...')
    fileSystem.mkdirTree('/working')

    // Write minimal Verilator runtime — replaces the full verilated.cpp (~3900 lines)
    // with ~200 lines that have zero C++ exception dependencies.
    // This eliminates invoke_* JS boundary crossings in the simulation hot loop.
    const { VERILATED_LIGHT_CPP } = await import('../lib/verilated-light')
    fileSystem.writeFile('/working/verilated_light.cpp', VERILATED_LIGHT_CPP)

    const isThreaded = threads > 0

    // When threading is enabled, patch headers and write thread pool implementation
    if (isThreaded) {
      postProgress('compile', 'Writing WASM threading headers...')
      const {
        VERILATED_H_MUTEX_INCLUDES,
        VERILATED_H_MUTEX_CLASS,
        VERILATED_THREADS_H_WASM,
        VERILATED_CONFIG_H_THREADED,
      } = await import('../lib/verilated-wasm-headers')
      const { VERILATED_THREADS_WASM_CPP } = await import('../lib/verilated-threads-wasm')

      // Patch verilated.h: replace std::mutex-based VerilatedMutex with atomics version
      const origVerilatedH = fileSystem.readFile('/verilator/include/verilated.h', { encoding: 'utf8' }) as string
      let patchedH = origVerilatedH
        .replace('#include <mutex>\n#include <thread>', VERILATED_H_MUTEX_INCLUDES.trim())

      // Replace VerilatedMutex class using string search (more robust than regex)
      const mutexStart = patchedH.indexOf('/// Mutex, wrapped to allow')
      if (mutexStart >= 0) {
        const classStart = patchedH.indexOf('class VL_CAPABILITY("mutex") VerilatedMutex final {', mutexStart)
        if (classStart >= 0) {
          // Find matching closing }; — count braces
          let depth = 0
          let i = patchedH.indexOf('{', classStart)
          for (; i < patchedH.length; i++) {
            if (patchedH[i] === '{') depth++
            if (patchedH[i] === '}') { depth--; if (depth === 0) break; }
          }
          const mutexEnd = i + 2 // include '};'
          patchedH = patchedH.substring(0, mutexStart) + VERILATED_H_MUTEX_CLASS.trim() + patchedH.substring(mutexEnd)
        }
      }
      fileSystem.writeFile('/verilator/include/verilated.h', patchedH)
      fileSystem.writeFile('/verilator/include/verilated_threads.h', VERILATED_THREADS_H_WASM)
      fileSystem.writeFile('/verilator/include/verilated_config.h', VERILATED_CONFIG_H_THREADED)
      fileSystem.writeFile('/working/verilated_threads_wasm.cpp', VERILATED_THREADS_WASM_CPP)
    }

    for (const file of files) {
      const fullPath = file.path.startsWith('/') ? file.path : `/working/${file.path}`
      const dir = fullPath.substring(0, fullPath.lastIndexOf('/'))
      fileSystem.mkdirTree(dir)
      fileSystem.writeFile(fullPath, file.content)
    }

    // Step 2: Compile + link
    if (!usingStub) {
      // Direct clang + wasm-ld compilation (no emcc/Python needed).
      // Uses -fwasm-exceptions for native WASM exception handling.
      postProgress('compile', `Compiling (${mode} mode${isThreaded ? ', threaded' : ''})...`)

      const cppFiles = files.filter(f => f.path.endsWith('.cpp') || f.path.endsWith('.cc'))
      const allCppPaths = [
        ...cppFiles.map(f => f.path.startsWith('/') ? f.path : `/working/${f.path}`),
        '/working/verilated_light.cpp',
        ...(isThreaded ? ['/working/verilated_threads_wasm.cpp'] : []),
      ]

      const sysroot = '/emscripten/cache/sysroot'
      const clangFlags = [
        '--target=wasm32-unknown-emscripten',
        '--sysroot=' + sysroot,
        '-std=c++17',
        '-O3',
        '-msimd128',
        '-fno-exceptions',
        '-ffunction-sections',
        '-fdata-sections',
        '-I/verilator/include',
        '-I/working',
        '-DVL_IGNORE_UNKNOWN_ARCH',
        '-DVERILATOR',
        // No VM_TRACE — manual VCD writer in harness, no VerilatedVcdC dependency
        ...(isThreaded
          ? ['-DVL_THREADED=1', '-matomics', '-mbulk-memory']
          : ['-DVL_THREADED=0']),
        '-D__EMSCRIPTEN__',
        '-D_LIBCPP_ABI_VERSION=2',
      ]

      // Compile each .cpp to .o (with caching, parallel when possible)
      const cacheMode = mode + (isThreaded ? '-threaded' : '')
      const objectFiles: string[] = []
      const toCompile: Array<{ cppPath: string; objPath: string; baseName: string; contentHash: string }> = []

      for (const cppPath of allCppPaths) {
        const baseName = cppPath.replace(/^.*\//, '').replace(/\.(cpp|cc|c)$/, '')
        const objPath = objPathFor(cppPath)
        objectFiles.push(objPath)

        const sourceContent = fileSystem!.readFile(cppPath, { encoding: 'utf8' }) as string
        const contentHash = hashContent(sourceContent)
        const cached = objCache.get(cppPath)

        if (cached && cached.contentHash === contentHash && cached.mode === cacheMode) {
          continue // Cache hit
        }
        toCompile.push({ cppPath, objPath, baseName, contentHash })
      }

      if (toCompile.length > 1 && clangWorkersReady && clangWorkers.length > 0) {
        // Parallel compilation using sub-workers
        postProgress('compile', `Compiling ${toCompile.length} files (${clangWorkers.length} parallel)...`)

        // Gather all file contents that sub-workers need
        // (headers are in their own FS via lazy packs, but source files need transferring)
        const allFileContents: Record<string, string> = {}
        for (const file of files) {
          const fullPath = file.path.startsWith('/') ? file.path : `/working/${file.path}`
          allFileContents[fullPath] = file.content
        }
        // Add the verilated_light.cpp
        allFileContents['/working/verilated_light.cpp'] = VERILATED_LIGHT_CPP
        // For threaded builds, pass patched headers and threading implementation to sub-workers
        if (isThreaded) {
          const {
            VERILATED_THREADS_H_WASM,
            VERILATED_CONFIG_H_THREADED,
          } = await import('../lib/verilated-wasm-headers')
          const { VERILATED_THREADS_WASM_CPP } = await import('../lib/verilated-threads-wasm')

          allFileContents['/working/verilated_threads_wasm.cpp'] = VERILATED_THREADS_WASM_CPP

          // Pass the already-patched headers to sub-workers
          allFileContents['/verilator/include/verilated.h'] = fileSystem.readFile('/verilator/include/verilated.h', { encoding: 'utf8' }) as string
          allFileContents['/verilator/include/verilated_threads.h'] = VERILATED_THREADS_H_WASM
          allFileContents['/verilator/include/verilated_config.h'] = VERILATED_CONFIG_H_THREADED
        }

        const promises: Promise<void>[] = []
        let workerIdx = 0

        for (const { cppPath, objPath, baseName, contentHash } of toCompile) {
          const worker = clangWorkers[workerIdx % clangWorkers.length]
          workerIdx++

          const id = `${baseName}-${Date.now()}`
          promises.push(
            compileFileParallel(worker, id, cppPath, objPath, clangFlags, allFileContents)
              .then((objData) => {
                // Write the .o back to our main filesystem for linking
                fileSystem!.writeFile(objPath, objData)
                objCache.set(cppPath, { contentHash, mode: cacheMode })
                postProgress('compile', `Compiled ${baseName}`)
              })
              .catch((err) => {
                postProgress('compile', `clang error: ${String(err).substring(0, 500)}`)
                throw err
              })
          )
        }

        try {
          await Promise.all(promises)
        } catch (err) {
          postError('Parallel compilation failed', String(err))
          return
        }
      } else if (toCompile.length > 0) {
        // Sequential fallback (single file or no pool)
        for (const { cppPath, objPath, baseName, contentHash } of toCompile) {
          postProgress('compile', `Compiling ${baseName}...`)
          const result = clangTool.exec(
            ['/usr/bin/clang++', ...clangFlags, '-c', cppPath, '-o', objPath],
            { cwd: '/working' },
          )
          if (result.returncode !== 0) {
            const details = result.stderr || result.stdout || '(no output)'
            postProgress('compile', `clang error: ${details.substring(0, 500)}`)
            postError(`Compilation failed for ${cppPath}`, details)
            objCache.delete(cppPath)
            return
          }
          objCache.set(cppPath, { contentHash, mode: cacheMode })
        }
      }

      // Link all .o files into output.wasm
      postProgress('compile', 'Linking...')
      const sysrootLib = `${sysroot}/lib/wasm32-emscripten`
      const ldFlags = [
        '--no-entry',
        '--gc-sections',                   // Remove unused code (critical for size + speed)
        '-O2',                             // Optimize output
        '--strip-debug',                   // Strip debug info
        '-z', 'stack-size=1048576',
        '--initial-memory=67108864',
        '--allow-undefined',
        '-L', '/opt/sysroot-lib',         // Optimized libs (-fwasm-exceptions) first
        '-L', sysrootLib,                 // Fallback to pack libs
        '-lc', '-lc++', '-lc++abi', '-lcompiler_rt', '-ldlmalloc',
        // Only export what we need — enables dead code elimination
        '--export=__wasm_call_ctors',
        '--export=__indirect_function_table',
        '--export=memory',
        '--export=malloc', '--export=free',
        '--export=sim_init', '--export=sim_eval', '--export=sim_get_time',
        '--export=sim_get_cycle_count', '--export=sim_get_signal_count',
        '--export=sim_get_signal_value', '--export=sim_set_signal_value',
        '--export=sim_get_signal_info', '--export=sim_reset',
        '--export=sim_destroy', '--export=sim_is_finished',
        '--export=sim_enable_trace', '--export=sim_get_vcd_data',
        '--export=sim_run_cycles',
        '--export=sim_bench_eval',
        ...(isThreaded ? [
          '--shared-memory',
          '--no-check-features',        // Sysroot libs lack atomics metadata but work at runtime
          '--import-memory',
          '--max-memory=268435456',
          '--export=wasm_get_thread_count',
          '--export=wasm_thread_entry',
        ] : []),
      ]

      // Write optimized sysroot libs (built with -fwasm-exceptions) to a separate
      // directory so they aren't overwritten by the emscripten pack's lazy loading.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const optimizedLibs = (self as any).__optimizedLibs as Array<{ name: string; data: Uint8Array }> | undefined
      if (optimizedLibs?.length) {
        try { fileSystem.mkdirTree('/opt/sysroot-lib') } catch { /* exists */ }
        for (const { name, data } of optimizedLibs) {
          fileSystem.writeFile(`/opt/sysroot-lib/${name}`, data)
        }
      }

      const ldResult = ldTool.exec(
        ['/usr/bin/wasm-ld', ...ldFlags, ...objectFiles, '-o', '/working/output.wasm'],
        { cwd: '/working' },
      )
      if (ldResult.returncode !== 0) {
        postError('Linking failed', ldResult.stderr || ldResult.stdout)
        return
      }

      // Always run wasm-opt — critical for simulation performance
      if (wasmOptTool) {
        postProgress('compile', 'Optimizing...')
        const optResult = wasmOptTool.exec(
          ['/usr/bin/wasm-opt', '-O3', '--enable-exception-handling',
           ...(isThreaded ? ['--enable-threads', '--enable-bulk-memory'] : []),
           '/working/output.wasm', '-o', '/working/output.wasm'],
          { cwd: '/working' },
        )
        if (optResult.returncode !== 0) {
          postProgress('compile', `wasm-opt warning: ${(optResult.stderr || '').substring(0, 200)}`)
        }
      }

      // Read the output WASM
      postProgress('compile', 'Reading output...')
      const wasmBytes = fileSystem.readFile('/working/output.wasm') as Uint8Array
      if (!wasmBytes || wasmBytes.length === 0) {
        postError('Compilation produced no WASM output')
        return
      }

      postProgress('compile', `Compilation complete: ${wasmBytes.length} bytes WASM`)

      // Transfer the compiled WASM to the main thread (no JS glue — direct clang output)
      const buffer = wasmBytes.buffer.slice(
        wasmBytes.byteOffset,
        wasmBytes.byteOffset + wasmBytes.byteLength,
      )
      self.postMessage(
        { type: 'compiled', wasmBytes: buffer, threaded: isThreaded },
        [buffer],
      )
      return
    }

    // Stub mode: use direct clang + wasm-ld (produces minimal test WASM)
    postProgress('compile', 'Compiling C++ to WASM object files (stub mode)...')

    const cppFiles = files.filter(f => f.path.endsWith('.cpp') || f.path.endsWith('.cc'))
    const objectFiles: string[] = []
    const allCppFiles = [
      ...cppFiles.map(f => f.path.startsWith('/') ? f.path : `/working/${f.path}`),
      '/verilator/include/verilated.cpp',
    ]

    const clangFlags = [...getClangFlags(), ...(extraFlags || [])]

    const stubMode = 'stub-' + mode
    for (const cppPath of allCppFiles) {
      const baseName = cppPath.replace(/^.*\//, '').replace(/\.(cpp|cc|c)$/, '')
      const objPath = objPathFor(cppPath)
      objectFiles.push(objPath)

      const sourceContent = fileSystem.readFile(cppPath, { encoding: 'utf8' }) as string
      const contentHash = hashContent(sourceContent)
      const cached = objCache.get(cppPath)

      if (cached && cached.contentHash === contentHash && cached.mode === stubMode) {
        continue
      }

      postProgress('compile', `Compiling ${baseName}...`)
      const result = clangTool.exec(
        ['/usr/bin/clang++', ...clangFlags, '-c', cppPath, '-o', objPath],
        { cwd: '/working' },
      )
      if (result.returncode !== 0) {
        const details = result.stderr || result.stdout || '(no output)'
        postProgress('compile', `clang error for ${cppPath}: ${details.substring(0, 500)}`)
        postError(`Compilation failed for ${cppPath}`, details)
        objCache.delete(cppPath)
        return
      }

      objCache.set(cppPath, { contentHash, mode: stubMode })
    }

    postProgress('compile', 'Linking WASM binary...')
    const outputPath = '/working/output.wasm'
    const ldResult = ldTool.exec(
      ['/usr/bin/wasm-ld', ...getLdFlags(), ...objectFiles, '-o', outputPath],
      { cwd: '/working' },
    )

    if (ldResult.returncode !== 0) {
      postError('Linking failed', ldResult.stderr || ldResult.stdout)
      return
    }

    // Step 4: Optionally run wasm-opt
    if (wasmOptTool) {
      postProgress('compile', 'Optimizing WASM binary...')
      const optResult = wasmOptTool.exec(
        [
          '/usr/bin/wasm-opt',
          '-O2',
          outputPath,
          '-o',
          outputPath,
        ],
        { cwd: '/working' }
      )

      if (optResult.returncode !== 0) {
        // wasm-opt failure is non-fatal — we still have the unoptimized binary
        postProgress('compile', `wasm-opt warning: ${optResult.stderr}`)
      }
    }

    // Step 5: Read the output .wasm and send it back
    postProgress('compile', 'Reading compiled WASM binary...')

    if (usingStub) {
      // In stub mode, generate a minimal valid WASM binary
      // The WASM binary format magic number + version, followed by an empty module
      const minimalWasm = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, // magic: \0asm
        0x01, 0x00, 0x00, 0x00, // version: 1
        // Type section (empty function types)
        0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
        // Function section
        0x03, 0x05, 0x04, 0x00, 0x00, 0x00, 0x00,
        // Export section — export sim_init, sim_step, sim_time, sim_finish
        0x07, 0x35, 0x04,
        // sim_init
        0x08, 0x73, 0x69, 0x6d, 0x5f, 0x69, 0x6e, 0x69, 0x74, 0x00, 0x00,
        // sim_step
        0x08, 0x73, 0x69, 0x6d, 0x5f, 0x73, 0x74, 0x65, 0x70, 0x00, 0x01,
        // sim_time
        0x08, 0x73, 0x69, 0x6d, 0x5f, 0x74, 0x69, 0x6d, 0x65, 0x00, 0x02,
        // sim_finish
        0x0a, 0x73, 0x69, 0x6d, 0x5f, 0x66, 0x69, 0x6e, 0x69, 0x73, 0x68, 0x00, 0x03,
        // Code section — 4 empty function bodies
        0x0a, 0x0d, 0x04,
        0x02, 0x00, 0x0b,
        0x02, 0x00, 0x0b,
        0x02, 0x00, 0x0b,
        0x02, 0x00, 0x0b,
      ])

      self.postMessage(
        { type: 'compiled', wasmBytes: minimalWasm.buffer },
        [minimalWasm.buffer] as unknown as Transferable[]
      )
      postProgress('compile', 'Stub compilation complete (no real WASM produced)')
      return
    }

    const wasmData = fileSystem.readFile(outputPath)
    const wasmBytes = wasmData instanceof Uint8Array
      ? wasmData.buffer
      : new TextEncoder().encode(wasmData as string).buffer

    // Transfer the buffer to avoid copying
    self.postMessage(
      { type: 'compiled', wasmBytes },
      [wasmBytes] as unknown as Transferable[]
    )

    postProgress('compile', 'Compilation complete')

    // Note: we intentionally do NOT clean up .o files — they are cached
    // in the virtual filesystem for incremental recompilation.
    // Only output.wasm is cleaned up since it's regenerated each time.
    try { fileSystem.unlink(outputPath) } catch { /* ignore */ }

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const stack = err instanceof Error ? err.stack : undefined
    postError(`Compilation error: ${message}`, stack)
  }
}

// ---- Message Handler ----

self.onmessage = async (e: MessageEvent<WorkerMessage>) => {
  const msg = e.data

  switch (msg.type) {
    case 'compile': {
      // Ensure initialized before compiling
      if (!initialized) {
        await initEmception()
      }
      await compile(msg.files, msg.flags, msg.mode || 'debug', msg.threads ?? 0)
      break
    }

    default:
      postError(`Unknown message type: ${(msg as { type: string }).type}`)
  }
}

// Auto-initialize when the worker starts
initEmception().catch((err) => {
  postError('Failed to initialize compiler', String(err))
})

export {}
