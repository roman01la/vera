/**
 * Simulation Runner Worker
 *
 * Loads a compiled simulation WASM module (produced by Emception from the
 * Verilator C++ output + harness) and drives it via the exported sim_* API.
 *
 * Communication with the main thread uses structured messages (see SimMessage
 * and SimResponse types in simulation-api.ts).
 */

/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope

// ── Types ──────────────────────────────────────────────────────────

interface SimExports {
  memory: WebAssembly.Memory
  sim_init: () => void
  sim_eval: () => number
  sim_get_time: () => number // uint64_t returned as number (safe up to 2^53)
  sim_get_cycle_count: () => number
  sim_get_signal_count: () => number
  sim_get_signal_value: (index: number) => number
  sim_set_signal_value: (index: number, value: number) => void
  sim_get_signal_info: (index: number, buf: number, buflen: number) => number
  sim_reset: () => void
  sim_destroy: () => void
  sim_is_finished: () => number
  sim_enable_trace: (enable: number) => void
  sim_get_vcd_data: (lenPtr: number) => number
  sim_run_cycles?: (n: number) => number  // Batch run in WASM — no JS crossing
  // Emscripten helpers
  malloc?: (size: number) => number
  free?: (ptr: number) => void
  _sim_init: () => void
  _sim_eval: () => number
  _sim_get_time: () => number
  _sim_get_cycle_count: () => number
  _sim_get_signal_count: () => number
  _sim_get_signal_value: (index: number) => number
  _sim_set_signal_value: (index: number, value: number) => void
  _sim_get_signal_info: (index: number, buf: number, buflen: number) => number
  _sim_reset: () => void
  _sim_destroy: () => void
  _sim_is_finished: () => number
  _sim_enable_trace: (enable: number) => void
  _sim_get_vcd_data: (lenPtr: number) => number
  _sim_run_cycles?: (n: number) => number
  _malloc?: (size: number) => number
  _free?: (ptr: number) => void
}

interface SignalInfoFromWasm {
  name: string
  width: number
  direction: 'input' | 'output' | 'internal'
}

// ── State ──────────────────────────────────────────────────────────

let wasmInstance: WebAssembly.Instance | null = null
let wasmModule: WebAssembly.Module | null = null
let simExports: SimExports | null = null
let emModule: any = null  // eslint-disable-line
let running = false
let paused = false
let signalCount = 0

// Threading state
let isThreaded = false
let threadWorkers: Worker[] = []
let sharedMemory: WebAssembly.Memory | null = null

// ── Emscripten invoke_* implementation ────────────────────────────
// These are used by Emscripten's setjmp/longjmp-based exception handling.
// invoke_XYZ(funcIndex, ...args) calls the function at wasmTable[funcIndex]
// and catches any exceptions (longjmp).

// Cached references — set once after instantiation, avoids property lookups in hot loop
let wasmTable: WebAssembly.Table | null = null
const cachedFns = new Map<string, Function>()

function cacheWasmTable(): void {
  if (!wasmInstance) return
  wasmTable = (wasmInstance.exports.__indirect_function_table ||
               wasmInstance.exports.table) as WebAssembly.Table | undefined || null
  cachedFns.clear()
}

// Emscripten exception state — shared between invoke_* and __cxa_* functions
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let __THREW__ = 0; void __THREW__
let __threwValue = 0

// Specialized invoke functions — avoid args.slice() allocation and generic dispatch.
// Each variant is hand-written for its arity to minimize overhead in the hot loop.
function invoke_v(index: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { wasmTable.get(index)(); return 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_i(index: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { return wasmTable.get(index)() ?? 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_ii(index: number, a: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { return wasmTable.get(index)(a) ?? 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_iii(index: number, a: number, b: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { return wasmTable.get(index)(a, b) ?? 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_vi(index: number, a: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { wasmTable.get(index)(a); return 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_vii(index: number, a: number, b: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { wasmTable.get(index)(a, b); return 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_viii(index: number, a: number, b: number, c: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { wasmTable.get(index)(a, b, c); return 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_iiii(index: number, a: number, b: number, c: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { return wasmTable.get(index)(a, b, c) ?? 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_viiii(index: number, a: number, b: number, c: number, d: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { wasmTable.get(index)(a, b, c, d); return 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}
function invoke_iiiii(index: number, a: number, b: number, c: number, d: number): number {
  if (!wasmTable) return 0
  __THREW__ = 0
  try { return wasmTable.get(index)(a, b, c, d) ?? 0 }
  catch (e) { __THREW__ = 1; __threwValue = typeof e === 'number' ? e : 0; return 0 }
}

// Generic fallback for rare invoke variants with 6+ args
function makeInvoke(numArgs: number): (...args: number[]) => number {
  return (...args: number[]) => {
    if (!wasmTable) return 0
    const fn = wasmTable.get(args[0])
    if (!fn) return 0
    __THREW__ = 0
    try {
      const result = fn(...args.slice(1, numArgs))
      return result ?? 0
    } catch (e) {
      __THREW__ = 1
      __threwValue = typeof e === 'number' ? e : 0
      return 0
    }
  }
}

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Resolve an export name. Emscripten may prefix with underscore.
 */
function getExport<T>(name: string): T | undefined {
  // Check cache first — avoids property lookup on wasmInstance.exports
  const cached = cachedFns.get(name)
  if (cached) return cached as T
  if (!simExports) return undefined
  const exports = simExports as unknown as Record<string, unknown>
  const direct = exports[name] as T | undefined
  if (direct !== undefined && typeof direct === 'function') {
    cachedFns.set(name, direct as Function)
    return direct
  }
  const prefixed = exports[`_${name}`] as T | undefined
  if (prefixed !== undefined && typeof prefixed === 'function') {
    cachedFns.set(name, prefixed as Function)
  }
  return prefixed
}

function callExport(name: string, ...args: number[]): number {
  const fn = getExport<(...a: number[]) => number | bigint>(name)
  if (!fn) throw new Error(`Export '${name}' not found in WASM module`)
  const result = fn(...args)
  // WASM i64 returns BigInt — convert to number for JS interop
  return typeof result === 'bigint' ? Number(result) : result
}

/**
 * Read a UTF-8 string from WASM memory.
 */
/** Get the raw ArrayBuffer backing WASM memory */
function getMemoryBuffer(): ArrayBuffer | SharedArrayBuffer | null {
  if (emModule) return emModule.HEAPU8.buffer
  if (sharedMemory) return sharedMemory.buffer
  if (simExports?.memory) {
    const mem = simExports.memory as unknown
    if (mem instanceof WebAssembly.Memory) return mem.buffer
    if (mem instanceof ArrayBuffer) return mem
  }
  return null
}

function readString(ptr: number, len: number): string {
  const buf = getMemoryBuffer()
  if (!buf) return ''
  const bytes = new Uint8Array(buf, ptr, len)
  // TextDecoder can't handle SharedArrayBuffer views — copy to regular ArrayBuffer
  const copy = buf instanceof SharedArrayBuffer ? new Uint8Array(bytes) : bytes
  return new TextDecoder().decode(copy)
}

/**
 * Allocate a buffer in WASM memory. Falls back to using the end of memory.
 */
function allocBuffer(size: number): number {
  const mallocFn = getExport<(s: number) => number>('malloc')
  if (mallocFn) return mallocFn(size)
  // Fallback: use a fixed scratch area at the end of memory
  const buf = getMemoryBuffer()
  if (!buf) throw new Error('No WASM memory')
  const pages = buf.byteLength / 65536
  return pages * 65536 - size - 64
}

function freeBuffer(ptr: number): void {
  const freeFn = getExport<(p: number) => void>('free')
  if (freeFn) freeFn(ptr)
}

/**
 * Query signal info from the WASM module for all signals.
 */
function querySignals(): SignalInfoFromWasm[] {
  const count = callExport('sim_get_signal_count')
  signalCount = count
  const signals: SignalInfoFromWasm[] = []
  const bufSize = 1024
  const bufPtr = allocBuffer(bufSize)

  for (let i = 0; i < count; i++) {
    const len = callExport('sim_get_signal_info', i, bufPtr, bufSize)
    const json = readString(bufPtr, len)
    try {
      const info = JSON.parse(json) as SignalInfoFromWasm
      signals.push(info)
    } catch {
      signals.push({ name: `signal_${i}`, width: 1, direction: 'internal' })
    }
  }

  freeBuffer(bufPtr)
  return signals
}

/**
 * Read current values of all signals.
 */
function readSignalValues(): Array<{ index: number; value: string }> {
  const values: Array<{ index: number; value: string }> = []
  for (let i = 0; i < signalCount; i++) {
    const raw = callExport('sim_get_signal_value', i)
    values.push({ index: i, value: raw.toString() })
  }
  return values
}

/**
 * Post a state update to the main thread.
 */
function postStateUpdate(): void {
  const raw = callExport('sim_get_cycle_count')
  const cycleCount = (typeof raw === 'number') ? raw >>> 0 : raw
  const signals = readSignalValues()
  self.postMessage({ type: 'state', cycleCount, signals })
}

// ── Emscripten import stubs ────────────────────────────────────────

/**
 * Build the import object that Emscripten-compiled WASM modules expect.
 * This provides minimal stubs for the syscalls and runtime functions
 * that the compiled harness needs.
 */
function buildEmscriptenImports(
  memoryRef: { memory: WebAssembly.Memory | null },
): WebAssembly.Imports {
  // Buffer for captured stdout output
  let stdoutBuffer = ''

  const env: Record<string, WebAssembly.ImportValue> = {
    // Memory will be set after instantiation or provided by module
    // Emscripten often expects these
    __memory_base: 0,
    __table_base: 0,

    // Syscall stubs — capture printf/puts output
    emscripten_memcpy_js: (dest: number, src: number, num: number) => {
      const buf = getMemoryBuffer()
      if (!buf) return
      new Uint8Array(buf).copyWithin(dest, src, src + num)
    },
    emscripten_memcpy_big: (dest: number, src: number, num: number) => {
      const buf = getMemoryBuffer()
      if (!buf) return
      new Uint8Array(buf).copyWithin(dest, src, src + num)
    },

    // fd_write (WASI-style) — captures stdout
    fd_write: (fd: number, iovs: number, iovsLen: number, nwrittenPtr: number): number => {
      if (!memoryRef.memory) return 0
      const view = new DataView(memoryRef.memory.buffer)
      const mem = new Uint8Array(memoryRef.memory.buffer)
      let totalWritten = 0

      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true)
        const len = view.getUint32(iovs + i * 8 + 4, true)
        const raw = mem.slice(ptr, ptr + len)
        const chunk = new TextDecoder().decode(raw instanceof SharedArrayBuffer ? new Uint8Array(raw) : raw)
        totalWritten += len

        if (fd === 1 || fd === 2) {
          // stdout or stderr — capture for $display
          stdoutBuffer += chunk
          // Flush complete lines
          let nlIdx: number
          while ((nlIdx = stdoutBuffer.indexOf('\n')) !== -1) {
            const line = stdoutBuffer.substring(0, nlIdx)
            stdoutBuffer = stdoutBuffer.substring(nlIdx + 1)
            if (line.length > 0) {
              self.postMessage({ type: 'display', text: line })
            }
          }
        }
      }

      if (nwrittenPtr) {
        view.setUint32(nwrittenPtr, totalWritten, true)
      }
      return 0 // success
    },

    // fd_seek
    fd_seek: (_fd: number, _offsetLow: number, _offsetHigh: number, _whence: number, _newOffset: number): number => {
      return 0
    },

    // fd_close
    fd_close: (_fd: number): number => {
      return 0
    },

    // proc_exit
    proc_exit: (_code: number) => {
      self.postMessage({ type: 'finished' })
    },

    // Emscripten abort
    abort: () => {
      self.postMessage({ type: 'display', text: '[sim] abort() called!' })
      throw new Error('WASM abort()')
    },

    // C runtime stubs
    __cxa_atexit: () => 0,
    __cxa_thread_atexit: () => 0,
    __cxa_pure_virtual: () => { throw new Error('pure virtual call') },
    __assert_fail: (condPtr: number, filePtr: number, line: number, funcPtr: number) => {
      const cond = condPtr ? readString(condPtr, 200).split('\0')[0] : '?'
      const file = filePtr ? readString(filePtr, 200).split('\0')[0] : '?'
      const func = funcPtr ? readString(funcPtr, 200).split('\0')[0] : '?'
      self.postMessage({ type: 'display', text: `[sim] ASSERT FAILED: ${cond} at ${file}:${line} in ${func}` })
      throw new Error(`assert failed: ${cond}`)
    },
    __dynamic_cast: (_ptr: number) => _ptr, // simplified: just return the pointer

    // String/memory operations
    strlen: (ptr: number): number => {
      if (!memoryRef.memory) return 0
      const buf = new Uint8Array(memoryRef.memory.buffer)
      let len = 0
      while (buf[ptr + len] !== 0 && ptr + len < buf.length) len++
      return len
    },
    memcpy: (dest: number, src: number, n: number): number => {
      if (!memoryRef.memory) return dest
      const buf = new Uint8Array(memoryRef.memory.buffer)
      buf.copyWithin(dest, src, src + n)
      return dest
    },
    memset: (ptr: number, val: number, n: number): number => {
      if (!memoryRef.memory) return ptr
      const buf = new Uint8Array(memoryRef.memory.buffer)
      buf.fill(val, ptr, ptr + n)
      return ptr
    },
    memmove: (dest: number, src: number, n: number): number => {
      if (!memoryRef.memory) return dest
      const buf = new Uint8Array(memoryRef.memory.buffer)
      buf.copyWithin(dest, src, src + n)
      return dest
    },

    // Threading stubs (single-threaded WASM)
    pthread_self: () => 0,
    pthread_getaffinity_np: () => -1,

    // I/O stubs
    iprintf: () => 0,
    puts: (ptr: number): number => {
      if (!memoryRef.memory) return 0
      const buf = new Uint8Array(memoryRef.memory.buffer)
      let str = ''
      let i = ptr
      while (buf[i] !== 0 && i < buf.length) str += String.fromCharCode(buf[i++])
      self.postMessage({ type: 'display', text: str })
      return 0
    },
    fflush: () => 0,
    vsnprintf: () => 0,
    isupper: (c: number) => (c >= 65 && c <= 90 ? 1 : 0),
    exit: (code: number) => { throw { status: code } },
    getenv: () => 0,
    clock_gettime: (_id: number, _ts: number) => -1,
    getrlimit: (_resource: number, rlim: number) => {
      // Return generous limits
      const buf = getMemoryBuffer()
      if (buf && rlim) {
        const view = new DataView(buf)
        view.setUint32(rlim, 0x7fffffff, true) // rlim_cur (soft limit)
        view.setUint32(rlim + 4, 0x7fffffff, true) // rlim_max (hard limit)
      }
      return 0
    },
    setrlimit: () => 0,
    __syscall_prlimit64: (_pid: number, _resource: number, _newLimit: number, oldLimit: number) => {
      const buf = getMemoryBuffer()
      if (buf && oldLimit) {
        const view = new DataView(buf)
        view.setUint32(oldLimit, 0x7fffffff, true) // rlim_cur
        view.setUint32(oldLimit + 4, 0, true)
        view.setUint32(oldLimit + 8, 0x7fffffff, true) // rlim_max
        view.setUint32(oldLimit + 12, 0, true)
      }
      return 0
    },
    __syscall_ugetrlimit: (_resource: number, rlim: number) => {
      const buf = getMemoryBuffer()
      if (buf && rlim) {
        const view = new DataView(buf)
        view.setUint32(rlim, 0x7fffffff, true)
        view.setUint32(rlim + 4, 0x7fffffff, true)
      }
      return 0
    },
    __syscall_setrlimit: () => 0,
    strdup: (_ptr: number): number => {
      return 0
    },

    emscripten_resize_heap: (requestedSize: number): number => {
      const buf = getMemoryBuffer()
      if (!buf) return 0
      // Try to grow the memory
      const mem = simExports?.memory as unknown
      if (mem instanceof WebAssembly.Memory) {
        const currentPages = buf.byteLength / 65536
        const neededPages = Math.ceil(requestedSize / 65536)
        const growth = neededPages - currentPages
        if (growth > 0) {
          try {
            mem.grow(growth)
            return 1
          } catch { return 0 }
        }
        return 1
      }
      return 0
    },
    emscripten_get_heap_max: (): number => {
      return 2147483648 // 2GB max
    },

    // Emscripten notification functions (no-ops)
    emscripten_notify_memory_growth: (_memoryIndex: number) => {},

    // setTempRet0 / getTempRet0 — used for exception state and 64-bit return values
    setTempRet0: (val: number) => { __threwValue = val },
    getTempRet0: (): number => __threwValue,

    // Emscripten exception state functions
    setThrew: (threw: number, value: number) => { __THREW__ = threw; __threwValue = value },

    // Emscripten invoke_* functions — indirect function calls with exception catching.
    // These call wasmTable[funcIndex](...args) and catch longjmp/throw.
    // Specialized invoke functions — hot path, avoid generic dispatch
    invoke_i,
    invoke_ii,
    invoke_iii,
    invoke_iiii,
    invoke_iiiii,
    invoke_v,
    invoke_vi,
    invoke_vii,
    invoke_viii,
    invoke_viiii,
    invoke_viiiii: makeInvoke(6),
    invoke_viiiiii: makeInvoke(7),

    // C++ exception handling
    __cxa_allocate_exception: (size: number): number => {
      // Allocate memory for the exception object via malloc
      const mallocFn = getExport<(s: number) => number>('malloc')
      return mallocFn ? mallocFn(size) : 0
    },
    __cxa_throw: (ptr: number, _type: number, _destructor: number) => {
      // Emscripten's exception mechanism: throw the pointer as a JS value.
      // The invoke_* wrappers will catch this and call setThrew.
      throw ptr
    },
    __cxa_begin_catch: (ptr: number): number => ptr,
    __cxa_end_catch: () => {},
    __cxa_find_matching_catch_2: () => 0,
    __cxa_find_matching_catch_3: () => 0,

    // Emscripten time
    emscripten_get_now: (): number => performance.now(),
    _emscripten_get_now_is_monotonic: (): number => 1,
  }

  const wasi_snapshot_preview1: Record<string, WebAssembly.ImportValue> = {
    fd_write: env.fd_write,
    fd_seek: env.fd_seek,
    fd_close: env.fd_close,
    proc_exit: env.proc_exit,
    environ_get: (_environ: number, _environBuf: number): number => 0,
    environ_sizes_get: (countPtr: number, sizePtr: number): number => {
      if (!memoryRef.memory) return 0
      const view = new DataView(memoryRef.memory.buffer)
      view.setUint32(countPtr, 0, true)
      view.setUint32(sizePtr, 0, true)
      return 0
    },
    clock_time_get: (_id: number, _precision: bigint, retPtr: number): number => {
      if (!memoryRef.memory) return 0
      const view = new DataView(memoryRef.memory.buffer)
      view.setBigUint64(retPtr, BigInt(Date.now()) * 1000000n, true)
      return 0
    },
    args_get: (_argv: number, _argvBuf: number): number => 0,
    args_sizes_get: (countPtr: number, sizePtr: number): number => {
      if (!memoryRef.memory) return 0
      const view = new DataView(memoryRef.memory.buffer)
      view.setUint32(countPtr, 0, true)
      view.setUint32(sizePtr, 0, true)
      return 0
    },
  }

  return {
    env,
    wasi_snapshot_preview1,
    wasi: wasi_snapshot_preview1,
  }
}

// Pause flag — shared with main thread via postMessage.
// Main thread calls Atomics.store(pauseFlag, 0, 1) to signal pause.
// The synchronous runLoop checks Atomics.load(pauseFlag, 0) each batch.
const pauseFlag = new Int32Array(new SharedArrayBuffer(4))
// Send the SAB to the main thread so it can set the flag directly
self.postMessage({ type: 'pause-flag', buffer: pauseFlag.buffer })

// ── Run loop ───────────────────────────────────────────────────────

function runLoop(maxCycles?: number): void {
  running = true
  paused = false
  Atomics.store(pauseFlag, 0, 0)

  const UPDATE_INTERVAL_MS = 250
  const CYCLES_PER_BATCH = isThreaded ? 1_000_000 : 5_000_000  // Smaller batches for threaded (needs message flush)

  const runCyclesFn = getExport<(n: number) => number>('sim_run_cycles')
  const evalFn = getExport<() => number>('sim_eval')!
  const isFinishedFn = getExport<() => number>('sim_is_finished')!
  const getSignalValueFn = getExport<(i: number) => number>('sim_get_signal_value')

  let lastUpdate = performance.now()
  let totalCycles = 0

  function runBatch() {
    if (!running || Atomics.load(pauseFlag, 0) !== 0) {
      paused = true
      postStateUpdate()
      return
    }

    let batchCycles = CYCLES_PER_BATCH
    if (maxCycles !== undefined) {
      batchCycles = Math.min(batchCycles, maxCycles - totalCycles)
      if (batchCycles <= 0) {
        running = false
        postStateUpdate()
        self.postMessage({ type: 'finished' })
        return
      }
    }

    if (runCyclesFn) {
      const ran = runCyclesFn(batchCycles)
      totalCycles += ran
      if (ran < batchCycles) {
        running = false
        postStateUpdate()
        self.postMessage({ type: 'finished' })
        return
      }
    } else {
      const evals = batchCycles * 2
      for (let i = 0; i < evals; i++) {
        evalFn()
      }
      totalCycles += batchCycles
      if (isFinishedFn()) {
        running = false
        postStateUpdate()
        self.postMessage({ type: 'finished' })
        return
      }
    }

    const now = performance.now()
    if (now - lastUpdate >= UPDATE_INTERVAL_MS) {
      const cycleCount = totalCycles
      const signals: Array<{ index: number; value: string }> = []
      if (getSignalValueFn) {
        for (let i = 0; i < signalCount; i++) {
          signals.push({ index: i, value: getSignalValueFn(i).toString() })
        }
      }
      self.postMessage({ type: 'state', cycleCount, signals })
      lastUpdate = now
    }

    // Schedule next batch — yields the event loop so messages can flush
    setTimeout(runBatch, 0)
  }

  runBatch()

  // Post final state when paused
  if (paused) {
    postStateUpdate()
  }
}

// ── Message handler ────────────────────────────────────────────────

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data

  try {
    switch (msg.type) {
      case 'load': {
        const wasmBytes: ArrayBuffer = msg.wasmBytes
        const jsGlue: string | undefined = msg.jsGlue
        isThreaded = msg.threaded === true

        // Clean up previous thread workers
        for (const w of threadWorkers) w.terminate()
        threadWorkers = []
        sharedMemory = null

        if (jsGlue) {
          // ── Emscripten mode: use the JS glue to bootstrap WASM ──
          // The JS glue from emcc handles all runtime initialization (memory,
          // stack, C++ runtime, exception handling, etc.)
          self.postMessage({ type: 'display', text: '[sim] Loading Emscripten module with JS glue...' })

          // Create a blob URL for the JS module
          // The JS glue expects to find the .wasm file — we override locateFile
          // to provide it from the ArrayBuffer
          const wasmBinary = new Uint8Array(wasmBytes)

          // Evaluate the JS glue to get the factory function
          const fn = new Function(jsGlue + '\nreturn createSimModule;')
          const createSimModule = fn()

          // Capture stdout/stderr for $display output
          const stdoutLines: string[] = []
          const mod = await createSimModule({
            wasmBinary,
            noInitialRun: true,
            print: (text: string) => {
              stdoutLines.push(text)
              self.postMessage({ type: 'display', text })
            },
            printErr: (text: string) => {
              self.postMessage({ type: 'display', text: `[stderr] ${text}` })
            },
          })

          // The Emscripten module exposes exports via _functionName
          simExports = {
            memory: mod.HEAPU8.buffer,
            sim_init: mod._sim_init,
            sim_eval: mod._sim_eval,
            sim_get_time: mod._sim_get_time,
            sim_get_cycle_count: mod._sim_get_cycle_count,
            sim_get_signal_count: mod._sim_get_signal_count,
            sim_get_signal_value: mod._sim_get_signal_value,
            sim_set_signal_value: mod._sim_set_signal_value,
            sim_get_signal_info: (idx: number, buf: number, buflen: number) =>
              mod._sim_get_signal_info(idx, buf, buflen),
            sim_reset: mod._sim_reset,
            sim_destroy: mod._sim_destroy,
            sim_is_finished: mod._sim_is_finished,
            sim_enable_trace: mod._sim_enable_trace,
            sim_get_vcd_data: mod._sim_get_vcd_data,
            _sim_init: mod._sim_init,
            _sim_eval: mod._sim_eval,
            _sim_get_time: mod._sim_get_time,
            _sim_get_cycle_count: mod._sim_get_cycle_count,
            _sim_get_signal_count: mod._sim_get_signal_count,
            _sim_get_signal_value: mod._sim_get_signal_value,
            _sim_set_signal_value: mod._sim_set_signal_value,
            _sim_get_signal_info: mod._sim_get_signal_info,
            _sim_reset: mod._sim_reset,
            _sim_destroy: mod._sim_destroy,
            _sim_is_finished: mod._sim_is_finished,
            _sim_enable_trace: mod._sim_enable_trace,
            _sim_get_vcd_data: mod._sim_get_vcd_data,
            _malloc: mod._malloc,
            _free: mod._free,
            malloc: mod._malloc,
            free: mod._free,
          } as unknown as SimExports

          // Store the Emscripten module for memory access
          emModule = mod

          self.postMessage({ type: 'display', text: `[sim] Emscripten module loaded, memory: ${mod.HEAPU8.buffer.byteLength} bytes` })

        } else {
          // ── Raw WASM mode: manual instantiation with import stubs ──
          wasmModule = await WebAssembly.compile(wasmBytes)

          // Log what the module needs
          const moduleImports = WebAssembly.Module.imports(wasmModule)
          const moduleExports = WebAssembly.Module.exports(wasmModule)
          const funcImports = moduleImports.filter(i => i.kind === 'function').map(i => `${i.module}.${i.name}`)
          self.postMessage({ type: 'display', text: `[sim] ${funcImports.length} function imports: ${funcImports.join(', ')}` })
          const exportNames = moduleExports.map(e => e.name).join(', ')
          self.postMessage({ type: 'display', text: `[sim] Exports: ${exportNames.substring(0, 500)}` })

          // For threaded builds, create shared memory
          if (isThreaded) {
            sharedMemory = new WebAssembly.Memory({
              initial: 1024,   // 64MB
              maximum: 4096,   // 256MB
              shared: true,
            })
            self.postMessage({ type: 'display', text: `[sim] Created shared memory: ${sharedMemory.buffer.byteLength} bytes` })
          }

          const memoryRef: { memory: WebAssembly.Memory | null } = {
            memory: isThreaded ? sharedMemory : null,
          }
          const imports = buildEmscriptenImports(memoryRef)

          // For threaded builds, provide shared memory as import
          if (isThreaded && sharedMemory) {
            const envImports = imports.env as Record<string, WebAssembly.ImportValue>
            envImports.memory = sharedMemory
          }

          // For each missing import, create a stub that logs when called then returns 0
          const stubbed: string[] = []
          for (const imp of moduleImports) {
            const ns = imp.module
            if (!imports[ns]) imports[ns] = {}
            const nsObj = imports[ns] as Record<string, WebAssembly.ImportValue>
            if (nsObj[imp.name] === undefined) {
              switch (imp.kind) {
                case 'function': {
                  const name = `${ns}.${imp.name}`
                  stubbed.push(name)
                  let callCount = 0
                  // Check if this function likely returns i64 (BigInt) based on name patterns
                  const returnsBigInt = imp.name.includes('RAND_RESET') || imp.name.includes('rand64')
                    || imp.name.includes('_Q') || imp.name.includes('time')
                  nsObj[imp.name] = (...args: unknown[]) => {
                    if (callCount++ < 5) {
                      self.postMessage({ type: 'display', text: `[stub] ${name}(${args.slice(0, 3).join(', ')})` })
                    }
                    return returnsBigInt ? BigInt(0) : 0
                  }
                  break
                }
                case 'memory': nsObj[imp.name] = new WebAssembly.Memory({ initial: 1024, maximum: 16384 }); break
                case 'table': nsObj[imp.name] = new WebAssembly.Table({ initial: 0, element: 'anyfunc' }); break
                case 'global': nsObj[imp.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, 0); break
              }
            }
          }
          if (stubbed.length > 0) {
            self.postMessage({ type: 'display', text: `[sim] Stubbed ${stubbed.length} functions: ${stubbed.join(', ')}` })
          }

          wasmInstance = await WebAssembly.instantiate(wasmModule, imports)
          simExports = wasmInstance.exports as unknown as SimExports
          cacheWasmTable()
          if (simExports.memory) {
            const mem = simExports.memory as unknown
            if (mem instanceof WebAssembly.Memory) memoryRef.memory = mem
          }
          self.postMessage({ type: 'display', text: `[sim] Instantiated, memory: ${getMemoryBuffer()?.byteLength || 0} bytes` })
        }

        // Call global constructors (required for raw wasm-ld output — C++ static init)
        const ctors = getExport<() => void>('__wasm_call_ctors')
        if (ctors) {
          self.postMessage({ type: 'display', text: '[sim] Running global constructors...' })
          ctors()
        }

        // For threaded builds: spawn worker threads BEFORE sim_init
        // Workers instantiate their WASM (reinitializing shared memory data segments).
        // Then sim_init writes task slot state which workers can see.
        const nThreads = (isThreaded && wasmModule && sharedMemory) ? (msg.threads ?? 1) - 1 : 0
        if (nThreads > 0) {
            self.postMessage({ type: 'display', text: `[sim] Spawning ${nThreads} thread workers...` })

            // Collect import info so workers can build their own stubs
            const importInfo = WebAssembly.Module.imports(wasmModule!).map(imp => ({
              module: imp.module,
              name: imp.name,
              kind: imp.kind,
            }))

            for (let i = 0; i < nThreads; i++) {
              const workerCode = `
                self.onmessage = async (e) => {
                  try {
                    const { wasmModule, memory, threadId, importInfo } = e.data;

                    // Build import stubs — functions can't be sent via postMessage
                    const imports = {};
                    for (const imp of importInfo) {
                      if (!imports[imp.module]) imports[imp.module] = {};
                      if (imp.kind === 'function') {
                        imports[imp.module][imp.name] = () => 0;
                      } else if (imp.kind === 'memory') {
                        imports[imp.module][imp.name] = memory;
                      } else if (imp.kind === 'table') {
                        imports[imp.module][imp.name] = new WebAssembly.Table({ initial: 0, element: 'anyfunc' });
                      } else if (imp.kind === 'global') {
                        imports[imp.module][imp.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
                      }
                    }

                    // Override memory import with the shared memory
                    if (imports.env) imports.env.memory = memory;

                    const instance = await WebAssembly.instantiate(wasmModule, imports);
                    // Report diagnostics before entering the blocking loop
                    const slotAddr = instance.exports.wasm_debug_slot_addr ? instance.exports.wasm_debug_slot_addr() : -1;
                    const numWorkers = instance.exports.wasm_debug_num_workers ? instance.exports.wasm_debug_num_workers() : -1;
                    const slotStatus = instance.exports.wasm_debug_slot_status ? instance.exports.wasm_debug_slot_status(threadId) : -1;
                    self.postMessage({ type: 'started', threadId, slotAddr, numWorkers, slotStatus });

                    // Call wasm_thread_entry — blocks until shutdown
                    instance.exports.wasm_thread_entry(threadId);
                    self.postMessage({ type: 'exited', threadId });
                  } catch (err) {
                    self.postMessage({ type: 'error', threadId: e.data.threadId, message: String(err) });
                  }
                };
              `
              const blob = new Blob([workerCode], { type: 'application/javascript' })
              const w = new Worker(URL.createObjectURL(blob))
              w.postMessage({ wasmModule: wasmModule!, memory: sharedMemory!, threadId: i, importInfo })
              threadWorkers.push(w)
            }

            // Wait for all workers to confirm they started
            self.postMessage({ type: 'display', text: `[sim] Waiting for ${nThreads} thread workers to start...` })
            await new Promise<void>((resolve) => {
              let started = 0
              for (const w of threadWorkers) {
                w.onmessage = (ev) => {
                  if (ev.data.type === 'started') {
                    started++
                    self.postMessage({ type: 'display', text: `[sim] Thread worker ${ev.data.threadId} started: slotAddr=${ev.data.slotAddr}, numWorkers=${ev.data.numWorkers}, status=${ev.data.slotStatus}` })
                    if (started >= nThreads) resolve()
                  } else if (ev.data.type === 'error') {
                    self.postMessage({ type: 'display', text: `[sim] Thread worker ${ev.data.threadId} error: ${ev.data.message}` })
                    resolve()  // Don't block forever on error
                  }
                }
              }
              // Timeout after 10s
              setTimeout(() => {
                if (started < nThreads) {
                  self.postMessage({ type: 'display', text: `[sim] Thread worker timeout: only ${started}/${nThreads} started` })
                }
                resolve()
              }, 10000)
            })
            self.postMessage({ type: 'display', text: `[sim] All thread workers ready` })
        }

        // Initialize the simulation (AFTER workers are ready for threaded builds)
        self.postMessage({ type: 'display', text: '[sim] Calling sim_init()...' })
        try {
          callExport('sim_init')
        } catch (e) {
          if (typeof e === 'number') {
            self.postMessage({ type: 'display', text: `[sim] C++ exception during init (ptr=${e}), continuing...` })
          } else {
            throw e
          }
        }

        // Debug: report main thread's view of task slots
        if (isThreaded) {
          const mainSlotAddr = callExport('wasm_debug_slot_addr')
          const mainNumWorkers = callExport('wasm_debug_num_workers')
          const mainSlotStatus = callExport('wasm_debug_slot_status', 0)
          self.postMessage({ type: 'display', text: `[sim] Main thread: slotAddr=${mainSlotAddr}, numWorkers=${mainNumWorkers}, slot0.status=${mainSlotStatus}` })
        }

        // Query signals
        const signals = querySignals()

        self.postMessage({ type: 'loaded', signals })
        break
      }

      case 'run': {
        if (!simExports) {
          self.postMessage({ type: 'error', message: 'No simulation loaded' })
          break
        }
        await runLoop(msg.maxCycles)
        break
      }

      case 'pause': {
        paused = true
        running = false
        Atomics.store(pauseFlag, 0, 1)  // Signal SAB-based loop to stop
        break
      }

      case 'step': {
        if (!simExports) {
          self.postMessage({ type: 'error', message: 'No simulation loaded' })
          break
        }
        const cycles = msg.cycles ?? 1
        // Step = two sim_eval calls per cycle (rising + falling edge)
        for (let i = 0; i < cycles * 2; i++) {
          const ok = callExport('sim_eval')
          if (!ok || callExport('sim_is_finished')) {
            postStateUpdate()
            self.postMessage({ type: 'finished' })
            return
          }
        }
        postStateUpdate()
        break
      }

      case 'reset': {
        if (!simExports) {
          self.postMessage({ type: 'error', message: 'No simulation loaded' })
          break
        }
        callExport('sim_reset')
        postStateUpdate()
        break
      }

      case 'set-signal': {
        if (!simExports) break
        callExport('sim_set_signal_value', msg.index, msg.value)
        // Re-evaluate so the new value propagates
        callExport('sim_eval')
        postStateUpdate()
        break
      }

      case 'enable-trace': {
        if (!simExports) break
        callExport('sim_enable_trace', msg.enabled ? 1 : 0)
        break
      }

      case 'get-vcd': {
        if (!simExports) {
          self.postMessage({ type: 'vcd-data', data: '' })
          break
        }
        const lenPtr = allocBuffer(4)
        const dataPtr = callExport('sim_get_vcd_data', lenPtr)
        // ALL memory reads must use a fresh buffer reference — WASM may have grown
        // memory during the call, detaching any previously held ArrayBuffer.
        const buf1 = getMemoryBuffer()
        if (!buf1) { self.postMessage({ type: 'vcd-data', data: '' }); break }
        const len = new DataView(buf1).getUint32(lenPtr, true)
        self.postMessage({ type: 'display', text: `[vcd] ptr=${dataPtr} len=${len} bufSize=${buf1.byteLength}` })
        if (len > 0 && dataPtr > 0) {
          const buf2 = getMemoryBuffer()!
          const bytes = new Uint8Array(buf2, dataPtr, Math.min(len, buf2.byteLength - dataPtr))
          let data = new TextDecoder().decode(bytes)
          // Strip any leading garbage before the VCD header
          const headerIdx = data.indexOf('$timescale')
          if (headerIdx > 0) data = data.substring(headerIdx)
          self.postMessage({ type: 'vcd-data', data })
        } else {
          self.postMessage({ type: 'vcd-data', data: '' })
        }
        freeBuffer(lenPtr)
        break
      }

      case 'bench': {
        if (!simExports) {
          self.postMessage({ type: 'error', message: 'No simulation loaded' })
          break
        }
        const benchN = msg.n ?? 1_000_000
        const benchFn = getExport<(n: number) => number>('sim_bench_eval')
        const runCycFn = getExport<(n: number) => number>('sim_run_cycles')
        const evalFn2 = getExport<() => number>('sim_eval')!
        const getCycleFn = getExport<() => number>('sim_get_cycle_count')
        const getSigFn = getExport<(i: number) => number>('sim_get_signal_value')
        const isFinFn = getExport<() => number>('sim_is_finished')

        const mhz = (n: number, ms: number) => (n / ms / 1000).toFixed(1)

        // 1. Bare eval
        const t0 = performance.now()
        if (benchFn) benchFn(benchN)
        const t1 = performance.now()

        // 2. sim_run_cycles (single call)
        if (runCycFn) runCycFn(benchN)
        const t2 = performance.now()

        // 3. Full loop with Atomics.load + state updates (matches real run loop)
        const batchSize = 5_000_000
        const sabFlag = new Int32Array(new SharedArrayBuffer(4))
        Atomics.store(sabFlag, 0, 0)
        const t3 = performance.now()
        {
          let rem = benchN
          let updates = 0
          while (rem > 0) {
            if (Atomics.load(sabFlag, 0) !== 0) break
            const batch = Math.min(batchSize, rem)
            if (runCycFn) runCycFn(batch)
            rem -= batch
            // Simulate state update
            if (getSigFn) for (let s = 0; s < signalCount; s++) getSigFn(s)
            updates++
          }
        }
        const t4 = performance.now()

        self.postMessage({ type: 'display', text: `[bench] n=${benchN}` })
        self.postMessage({ type: 'display', text: `  bare eval:       ${(t1-t0).toFixed(1)}ms  (${mhz(benchN, t1-t0)} MHz)` })
        self.postMessage({ type: 'display', text: `  sim_run_cycles:  ${(t2-t1).toFixed(1)}ms  (${mhz(benchN, t2-t1)} MHz)` })
        self.postMessage({ type: 'display', text: `  full loop:       ${(t4-t3).toFixed(1)}ms  (${mhz(benchN, t4-t3)} MHz)` })
        self.postMessage({ type: 'bench-done' })
        break
      }

      default:
        self.postMessage({ type: 'error', message: `Unknown message type: ${msg.type}` })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    self.postMessage({ type: 'error', message })
  }
}

export {}
