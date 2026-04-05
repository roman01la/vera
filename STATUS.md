# Vera — Project Status

## What Works

The full Verilog-to-simulation pipeline runs in the browser:

1. **Editor** — Monaco editor with Verilog syntax, example projects, file explorer
2. **Verilator** — `verilator_bin.wasm` transpiles `.v` to C++ (< 1s)
3. **Emception** — LLVM/Clang compiled to WASM compiles C++ to `.wasm` (~2s counter, ~10s TPU with parallel workers)
4. **Simulation** — Hot-loads compiled WASM, runs at ~200 MHz (counter) / ~120 MHz (TPU 16x16)
5. **Multi-threaded simulation** — Optional `--threads 2` via MT toggle, uses WASM atomics + Web Workers
6. **Waveform Viewer** — Surfer iframe embed, loads VCD from simulation
7. **Signal Inspector** — Live signal values in hex/dec/bin
8. **Console** — Compile output, `$display` messages, error diagnostics
9. **Cloudflare deployment** — Workers + R2 for large pack files

## Performance (single-threaded)

| Design | Lines | WASM Size | sim_run_cycles | Displayed |
|--------|-------|-----------|---------------|-----------|
| counter.v | 12 | 26 KB | 209 MHz | 200 MHz |
| PicoRV32 SoC | 3,151 | 48 KB | 112 MHz | 120 MHz |
| TPU 16x16 | 5,267 | 157 KB | 108 MHz | 120 MHz |

### Optimizations applied
- No-exception sysroot libs (`libc++-noexcept.a`)
- All Verilator runtime stubs in WASM (zero `invoke_*` JS boundary crossings)
- `sim_run_cycles(n)` — batched eval entirely in WASM, single JS call
- Single eval per cycle (posedge only, skip redundant negedge)
- Pause via `Atomics.load` on `SharedArrayBuffer` flag (no async yield)
- JS-tracked cycle counter (avoids uint32 wrapping from WASM)

## Multi-threaded Simulation

Enabled via the **MT** checkbox in the toolbar. Uses Verilator's `--threads 2` mode.

### Architecture
```
simulation.worker.ts (main thread)
  ├─ WASM module with SharedArrayBuffer memory
  │   ├─ sim_eval() dispatches MTasks to workers via atomics
  │   ├─ VlThreadPool (atomics-based, replaces pthreads)
  │   └─ VlMTaskVertex (std::atomic — works natively)
  ├─ Web Worker 0 (same WASM, shared memory)
  │   └─ wasm_thread_entry(0) — worker loop
  └─ ...
```

### How it works
- `verilated-wasm-headers.ts` patches `verilated.h` to replace `std::mutex` with WASM atomics spinlock
- `verilated-threads-wasm.ts` implements `VlThreadPool` using `__builtin_wasm_memory_atomic_wait32/notify`
- Compilation adds `-matomics -mbulk-memory --shared-memory --import-memory`
- Workers are spawned as blob Web Workers that instantiate the same WASM module with shared memory
- Workers wait in `wasm_thread_entry()` for tasks, execute MTasks, signal completion via atomics

### Limitations
- Threading adds overhead (~33% slower) for small designs due to per-MTask Atomics.wait/notify cost
- Sysroot libs lack atomics metadata — linked with `--no-check-features`
- Some designs can't be parallelized (Verilator warns `UNOPTTHREADS`)
- Hardcoded to 2 threads (1 main + 1 worker)

## Emception Build

The LLVM box was rebuilt with emsdk 3.1.24 on a Hetzner CPX52 server. Matching `.mjs` + `.wasm` pairs.

### Bug fixes applied to `.mjs` files
1. `EmProcess.mjs` — `ErrnoError.name = "ErrnoError"` in constructor
2. `EmProcess.mjs` — `FS.genericErrors || {}` guard

### Rebuilding
```bash
# Server: emception-build (Hetzner, stopped)
hcloud server poweron emception-build
ssh root@168.119.115.141
# Artifacts at /root/emception/build/
# Fetch: scripts/fetch-emception-from-server.sh 168.119.115.141
# Stop: hcloud server shutdown emception-build
```

## Architecture Overview

```
User writes Verilog
        │
        ▼
┌─────────────────┐
│ verilator.worker │  verilator_bin.wasm
│   Verilog → C++ │  < 1 second
└────────┬────────┘
         │ C++ files
         ▼
┌─────────────────┐
│ compiler.worker  │  Emception (llvm-box.wasm + binaryen-box.wasm)
│    C++ → WASM   │  ~2-10s, 4 parallel clang sub-workers
└────────┬────────┘
         │ simulation.wasm
         ▼
┌─────────────────┐
│ simulation.worker│  Hot-loads compiled WASM
│   Run/Pause/Step │  ~200 MHz (single-threaded) / ~120 MHz (threaded)
└────────┬────────┘
         │ signal values, VCD data
         ▼
   UI (Vue 3 + Monaco + Surfer)
```

## Key Source Files

| Path | Purpose |
|------|---------|
| `src/workers/compiler.worker.ts` | Orchestrates Emception compilation pipeline |
| `src/workers/clang-worker.ts` | Parallel clang sub-worker |
| `src/workers/simulation.worker.ts` | Runs compiled simulation WASM, spawns thread workers |
| `src/workers/verilator.worker.ts` | Runs verilator_bin.wasm |
| `src/lib/harness-template.ts` | C++ harness with manual VCD writer |
| `src/lib/verilated-light.ts` | Minimal Verilator runtime (~200 lines) |
| `src/lib/verilated-wasm-headers.ts` | Patched headers for WASM threading |
| `src/lib/verilated-threads-wasm.ts` | WASM thread pool implementation |
| `src/pipeline/pipeline.ts` | Pipeline orchestration (verilate → compile → load → run) |

## Critical Files (not in git)

| Path | Size | Source |
|------|------|--------|
| `public/emception/packages/emscripten.pack` | 375 MB | Emception build |
| `public/emception/packages/wasm.pack` | 70 MB | Emception build |
| `public/emception/llvm/llvm-box.wasm` | 57 MB | Emception build |
| `public/emception/llvm/llvm-box.mjs` | 93 KB | Emception build |
| `public/wasm/verilator_bin.wasm` | ~7 MB | `scripts/build-verilator-wasm.sh` |
| `public/wasm/sysroot-lib/*.a` | ~12 MB | emsdk 3.1.24 noexcept build |
