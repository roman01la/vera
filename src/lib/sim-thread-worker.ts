/**
 * Simulation thread sub-worker.
 *
 * Spawned by simulation.worker.ts when threading is enabled.
 * Each sub-worker:
 *   1. Receives the compiled WASM module + shared memory from the parent
 *   2. Instantiates the same WASM with the shared memory
 *   3. Calls wasm_thread_entry(threadId) which enters a blocking loop
 *   4. The C++ code uses WASM atomics to wait for tasks and execute them
 *
 * Communication:
 *   Parent -> Worker: { type: 'start', wasmModule, memory, imports, threadId }
 *   Worker -> Parent: { type: 'started' }
 *   Worker -> Parent: { type: 'exited' }  (when shutdown signal received)
 *   Worker -> Parent: { type: 'error', message }
 */

/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data

  if (msg.type !== 'start') return

  const { wasmModule, memory, threadId } = msg as {
    wasmModule: WebAssembly.Module
    memory: WebAssembly.Memory
    threadId: number
  }

  try {
    // Build minimal imports — sub-workers only need memory and basic stubs
    const imports: WebAssembly.Imports = {
      env: {
        memory,
        __memory_base: 0,
        __table_base: 0,
        // Minimal stubs for functions the WASM module imports
        emscripten_memcpy_js: (dest: number, src: number, num: number) => {
          new Uint8Array(memory.buffer).copyWithin(dest, src, src + num)
        },
        emscripten_memcpy_big: (dest: number, src: number, num: number) => {
          new Uint8Array(memory.buffer).copyWithin(dest, src, src + num)
        },
        fd_write: () => 0,
        fd_seek: () => 0,
        fd_close: () => 0,
        proc_exit: () => {},
        abort: () => { throw new Error('abort') },
        __cxa_atexit: () => 0,
        __cxa_thread_atexit: () => 0,
        __cxa_pure_virtual: () => { throw new Error('pure virtual call') },
        __assert_fail: () => { throw new Error('assert failed') },
        __dynamic_cast: (ptr: number) => ptr,
        strlen: (ptr: number): number => {
          const buf = new Uint8Array(memory.buffer)
          let len = 0
          while (buf[ptr + len] !== 0 && ptr + len < buf.length) len++
          return len
        },
        memcpy: (dest: number, src: number, n: number): number => {
          new Uint8Array(memory.buffer).copyWithin(dest, src, src + n)
          return dest
        },
        memset: (ptr: number, val: number, n: number): number => {
          new Uint8Array(memory.buffer).fill(val, ptr, ptr + n)
          return ptr
        },
        memmove: (dest: number, src: number, n: number): number => {
          new Uint8Array(memory.buffer).copyWithin(dest, src, src + n)
          return dest
        },
        pthread_self: () => threadId + 1,  // Non-zero thread ID
        pthread_getaffinity_np: () => -1,
        iprintf: () => 0,
        puts: () => 0,
        fflush: () => 0,
        vsnprintf: () => 0,
        isupper: (c: number) => (c >= 65 && c <= 90 ? 1 : 0),
        exit: () => {},
        getenv: () => 0,
        clock_gettime: () => -1,
        getrlimit: () => 0,
        setrlimit: () => 0,
        __syscall_prlimit64: () => 0,
        __syscall_ugetrlimit: () => 0,
        __syscall_setrlimit: () => 0,
        strdup: () => 0,
        emscripten_resize_heap: () => 0,
        emscripten_get_heap_max: () => 2147483648,
        emscripten_notify_memory_growth: () => {},
        setTempRet0: () => {},
        getTempRet0: () => 0,
        setThrew: () => {},
        emscripten_get_now: () => performance.now(),
        _emscripten_get_now_is_monotonic: () => 1,
        // Exception stubs
        __cxa_allocate_exception: () => 0,
        __cxa_throw: () => { throw 0 },
        __cxa_begin_catch: (ptr: number) => ptr,
        __cxa_end_catch: () => {},
        __cxa_find_matching_catch_2: () => 0,
        __cxa_find_matching_catch_3: () => 0,
        // invoke_* stubs (sub-workers shouldn't need these but must satisfy imports)
        invoke_v: () => 0,
        invoke_i: () => 0,
        invoke_ii: () => 0,
        invoke_iii: () => 0,
        invoke_iiii: () => 0,
        invoke_iiiii: () => 0,
        invoke_vi: () => 0,
        invoke_vii: () => 0,
        invoke_viii: () => 0,
        invoke_viiii: () => 0,
        invoke_viiiii: () => 0,
        invoke_viiiiii: () => 0,
      },
      wasi_snapshot_preview1: {
        fd_write: () => 0,
        fd_seek: () => 0,
        fd_close: () => 0,
        proc_exit: () => {},
        environ_get: () => 0,
        environ_sizes_get: () => 0,
        clock_time_get: () => 0,
        args_get: () => 0,
        args_sizes_get: () => 0,
      },
    }

    // Dynamically stub any missing imports
    const moduleImports = WebAssembly.Module.imports(wasmModule)
    for (const imp of moduleImports) {
      const ns = imp.module
      if (!imports[ns]) imports[ns] = {}
      const nsObj = imports[ns] as Record<string, WebAssembly.ImportValue>
      if (nsObj[imp.name] === undefined) {
        switch (imp.kind) {
          case 'function':
            nsObj[imp.name] = () => 0
            break
          case 'memory':
            nsObj[imp.name] = memory
            break
          case 'table':
            nsObj[imp.name] = new WebAssembly.Table({ initial: 0, element: 'anyfunc' })
            break
          case 'global':
            nsObj[imp.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, 0)
            break
        }
      }
    }

    // Instantiate with shared memory
    const instance = await WebAssembly.instantiate(wasmModule, imports)

    // Call __wasm_call_ctors if it exists (C++ static initialization)
    const ctors = instance.exports.__wasm_call_ctors as (() => void) | undefined
    if (ctors) ctors()

    self.postMessage({ type: 'started' })

    // Enter the worker loop — this blocks until shutdown
    const entry = instance.exports.wasm_thread_entry as ((id: number) => void) | undefined
    if (entry) {
      entry(threadId)
    }

    self.postMessage({ type: 'exited' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    self.postMessage({ type: 'error', message })
  }
}

export {}
