# WASM Threading for Verilator Simulation

## Goal
Enable multi-threaded simulation using Verilator's `--threads N` mode with WASM atomics + Web Workers.

## Current State (2026-04-05)
- Single-threaded simulation at ~175 MHz (counter.v benchmark)
- `VL_THREADED=0` — threading disabled
- VlThreadPool is stubbed out in verilated_light.cpp

## Architecture (Option B: Custom WASM Atomics)

```
simulation.worker.ts (main thread)
  ├─ WASM module with SharedArrayBuffer memory
  │   ├─ sim_eval() → distributes MTasks to workers via shared memory
  │   ├─ VlThreadPool (atomics-based, no pthreads)
  │   └─ VlMTaskVertex (std::atomic — works natively)
  │
  ├─ Web Worker 0 (same WASM, shared memory)
  │   └─ calls wasm_thread_entry(0) → worker loop
  ├─ Web Worker 1
  │   └─ calls wasm_thread_entry(1) → worker loop
  └─ ...
```

## Implementation Steps

### Step 1: Patch Verilator Headers for WASM
**Files to patch in virtual FS (written by compiler.worker.ts):**

1. **`verilated.h`** — Replace `VerilatedMutex` class:
   - Remove `std::mutex m_mutex` member
   - Replace with `std::atomic<int32_t> m_locked{0}`
   - `lock()` → atomics spinlock + `__builtin_wasm_memory_atomic_wait32`
   - `unlock()` → atomic store + `__builtin_wasm_memory_atomic_notify`
   - `try_lock()` → atomic exchange

2. **`verilated_threads.h`** — Replace `VlWorkerThread`:
   - Remove `std::condition_variable_any m_cv`
   - Remove `std::thread m_cthread` / `pthread_t m_pthread`
   - Replace with shared task slot (atomic status + fn pointer)
   - Worker loop uses `__builtin_wasm_memory_atomic_wait32`

3. **`verilated_config.h`** — Set `VL_THREADED 1`

### Step 2: Write verilated_threads_wasm.cpp
Custom implementation of:
- `VlMTaskVertex` — works as-is (uses std::atomic)
- `VlWorkerThread` — replaces thread creation with exported entry points
- `VlThreadPool` — replaces pthread pool with shared-memory task slots

Entry points exported to JS:
- `wasm_get_thread_count()` → how many Web Workers to spawn
- `wasm_thread_entry(thread_id)` → worker main loop

### Step 3: Compilation Changes
```
clang flags:
  -matomics              # enable WASM atomics
  -mbulk-memory          # enable bulk memory ops
  -DVL_THREADED=1        # enable Verilator threading
  --target=wasm32-unknown-emscripten

wasm-ld flags:
  --shared-memory        # SharedArrayBuffer-backed memory
  --import-memory        # memory imported (shared across instances)
  --max-memory=...       # must specify max for shared memory

linker exports:
  --export=wasm_get_thread_count
  --export=wasm_thread_entry
```

### Step 4: Verilator --threads Flag
Add `--threads N` to Verilator arguments. This generates:
- Per-MTask evaluation functions
- MTask dependency graph
- Thread pool initialization in model constructor

### Step 5: Simulation Worker Changes
`simulation.worker.ts` changes:
1. Create WASM module with `new WebAssembly.Memory({ shared: true, initial, maximum })`
2. After `sim_init()`, call `wasm_get_thread_count()` to know how many workers
3. Spawn Web Workers, pass shared memory + WASM module
4. Each sub-worker instantiates same WASM, calls `wasm_thread_entry(id)`
5. Main thread calls `sim_run_cycles()` as before — threading is transparent

### Step 6: HTTP Headers (COOP/COEP)
Required for `SharedArrayBuffer`:
```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

Add to:
- `vite.config.ts` (dev server)
- `wrangler.toml` / Cloudflare Worker (production)

## Key Challenges

1. **`std::mutex` in WASM** — No futex support. Must replace with atomics spinlock.
   WASM has `memory.atomic.wait32` (blocks thread) and `memory.atomic.notify`.

2. **`std::condition_variable`** — Must replace with atomics wait/notify.
   In WASM, `memory.atomic.wait32` blocks the worker thread until notified.

3. **`std::thread`** — Cannot create threads from WASM.
   JS must spawn Web Workers and call `wasm_thread_entry()`.

4. **`std::this_thread::yield()`** — No OS scheduler in WASM.
   Can be implemented as `__builtin_wasm_memory_atomic_wait32` with timeout=0.

5. **Header patching** — Must modify `verilated.h` and `verilated_threads.h` in the
   virtual filesystem to remove `<mutex>`, `<condition_variable>`, `<thread>` includes
   and replace with atomics-based implementations.

6. **Shared memory size** — `WebAssembly.Memory({ shared: true })` requires
   `maximum` to be specified upfront. Can't grow dynamically.

7. **Thread-local storage** — `thread_local` in C++ maps to WASM TLS which requires
   special linker support. Verilator uses `thread_local` for `Verilated::t_s`.

## Estimated Effort
- Header patching: 1-2 sessions
- verilated_threads_wasm.cpp: 1 session
- Compilation/linker changes: 1 session
- Web Worker spawning: 1 session
- Testing/debugging: 2-3 sessions
- **Total: ~6-8 sessions**

## File Inventory
- `src/lib/verilated-threads-wasm.ts` — WASM thread pool implementation (draft)
- `src/lib/verilated-light.ts` — Current single-threaded runtime (backup)
- `public/wasm/backup-nothread/` — Backup of current sysroot libs
- `public/emception/backup/` — Backup of current Emception artifacts
