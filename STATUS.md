# Vera — Project Status

## What Works

The full Verilog-to-simulation pipeline runs in the browser:

1. **Editor** — Monaco editor with Verilog syntax, example projects, file explorer
2. **Verilator** — `verilator_bin.wasm` transpiles `.v` to C++ (< 1s)
3. **Emception** — LLVM/Clang compiled to WASM compiles C++ to `.wasm` (~3s incremental with parallel workers)
4. **Simulation** — Hot-loads compiled WASM, runs at ~150 MHz (no tracing) / ~59 MHz (VCD tracing)
5. **Waveform Viewer** — Surfer iframe embed, loads VCD from simulation
6. **Signal Inspector** — Live signal values in hex/dec/bin
7. **Console** — Compile output, `$display` messages, error diagnostics
8. **Cloudflare deployment** — Workers + R2 for large pack files

## What's Broken

**The Emception LLVM box `.mjs` files are mismatched with the `.wasm` files.**

During the emsdk 5.0.5 investigation, the original emsdk 3.1.24 `.mjs` files (Emscripten JS glue code) were overwritten and cannot be recovered:

- The `.mjs` files are NOT stored in git (too large, generated artifacts)
- The `.mjs` files are NOT inside the `.pack` files (packs only contain `.wasm` binaries)
- The Hetzner build server that produced them was deleted
- The Cloudflare R2 bucket doesn't have them

**Current state of files in `public/emception/`:**

| File | Version | Status |
|------|---------|--------|
| `llvm/llvm-box.mjs` | emsdk 5.0.5 | Has bug fixes but incompatible with old `.wasm` |
| `llvm/llvm-box.wasm` | emsdk 5.0.5 | Matches `.mjs` but clang can't compile (header incompatibility) |
| `binaryen/binaryen-box.mjs` | emsdk 5.0.5 | Same situation |
| `binaryen/binaryen-box.wasm` | emsdk 5.0.5 | Same situation |
| `packages/emscripten.pack` | emsdk 3.1.24 | Original, has sysroot headers |
| `packages/wasm.pack` | emsdk 3.1.24 | Original, contains old `.wasm` files |
| `EmProcess.mjs` | Patched | Has 5 bug fixes (see below) |
| `wasm-package/*` | emsdk 3.1.24 | Original, works |

**To fix:** Rebuild Emception with emsdk 3.1.24 to get matching `.mjs` + `.wasm` pairs.

## Bug Fixes Discovered

These fixes must be applied to the `.mjs` files after any rebuild:

### 1. `EmProcess.mjs` — ErrnoError.name (CRITICAL)

The `#improveErrnoError()` method replaces `FS.ErrnoError` with a custom class. Without `this.name = "ErrnoError"`, all syscall error handling breaks because catch blocks check `e.name === "ErrnoError"`.

```javascript
// In #improveErrnoError(), add to the constructor:
this.name = "ErrnoError";
```

### 2. `llvm-box.mjs` / `binaryen-box.mjs` — updateMemoryViews (CRITICAL)

When `WebAssembly.Memory` grows, the local `HEAPU8`/`HEAP32` variables are updated but `Module.HEAPU8`/`Module.HEAP32` become stale (pointing to a detached ArrayBuffer). `EmProcess.exec()` then operates on dead memory.

```javascript
// Add at the end of updateMemoryViews():
Module.HEAPU8 = HEAPU8;
Module.HEAP32 = HEAP32;
```

### 3. `EmProcess.mjs` — allocateUTF8 fallback

emsdk 5.0.5 removed `allocateUTF8`. Use a fallback:

```javascript
const allocUTF8 = this._module.allocateUTF8 || ((str) => {
    const len = this._module.lengthBytesUTF8(str) + 1;
    const ptr = this._module._malloc(len);
    this._module.stringToUTF8(str, ptr, len);
    return ptr;
});
```

### 4. `EmProcess.mjs` — FS.genericErrors guard

emsdk 5.0.5 may not define `FS.genericErrors`. Guard with `|| {}`:

```javascript
Object.keys(FS.genericErrors || {}).forEach(...)
```

### 5. `EmProcess.mjs` — Module constructor compatibility

emsdk 3.1.24 uses `new Module()` (constructor). emsdk 5.0.5 uses `Module()` (async factory). Support both:

```javascript
try {
    this._module = await new Module(moduleOpts);
} catch (e) {
    if (e instanceof TypeError) {
        this._module = await Module(moduleOpts);
    } else { throw e; }
}
```

### 6. `clang-worker.ts` — Pre-fetch wasmBinary

Sub-workers must fetch `llvm-box.wasm` via HTTP to avoid loading a mismatched version from the virtual FS pack:

```javascript
const resp = await fetch(`${origin}/wasm/llvm-box.wasm`);
if (resp.ok) wasmBinary = new Uint8Array(await resp.arrayBuffer());
```

## Rebuilding Emception on Hetzner

The LLVM box must be rebuilt from the Emception source to get matching `.mjs` + `.wasm` pairs. This requires a powerful server (LLVM compilation is CPU/RAM intensive).

### Step 1: Create a Hetzner Server

```bash
# Install hcloud CLI: brew install hcloud
# Set API token: hcloud context create vera

# Create a dedicated build server (CPX51 = 16 vCPU, 32GB RAM)
hcloud server create \
  --name emception-build \
  --type cpx51 \
  --image ubuntu-24.04 \
  --ssh-key <your-key-name> \
  --user-data-file scripts/emception-cloud-init.sh

# Or for faster builds, use a CCX63 (48 vCPU, 192GB RAM)
hcloud server create \
  --name emception-build \
  --type ccx63 \
  --image ubuntu-24.04 \
  --ssh-key <your-key-name> \
  --user-data-file scripts/emception-cloud-init.sh
```

### Step 2: Monitor the Build

```bash
# SSH into the server
ssh root@<server-ip>

# Watch the build log
tail -f /root/emception-build.log

# Check if build is complete
test -f /root/BUILD_COMPLETE && echo "DONE" || echo "Still building..."
```

The build takes **30–60 minutes on 16+ cores**. The cloud-init script (`scripts/emception-cloud-init.sh`) handles everything automatically.

### Step 3: Fetch Artifacts

```bash
# Use the fetch script (updates the default IP first)
scripts/fetch-emception-from-server.sh <server-ip>
```

This rsync's the build output to `public/emception/`. Key files:

```
build/emception/
├── llvm/
│   └── llvm-box.mjs          ← JS glue (MUST match .wasm)
├── binaryen/
│   └── binaryen-box.mjs      ← JS glue (MUST match .wasm)
├── packages/
│   ├── emscripten.pack(.br)   ← Sysroot headers + emscripten tools
│   ├── wasm.pack(.br)         ← Contains .wasm binaries
│   └── cpython.pack(.br)      ← Python stdlib (for emcc, not used by us)
└── wasm-package/
    ├── wasm-package.mjs
    └── wasm-package.wasm

build/llvm/bin/
└── llvm-box.wasm              ← LLVM toolchain WASM binary

build/binaryen/bin/
└── binaryen-box.wasm          ← Binaryen WASM binary
```

### Step 4: Apply Bug Fixes

After fetching, apply the 6 bug fixes listed above to `EmProcess.mjs`, `llvm-box.mjs`, and `binaryen-box.mjs`.

### Step 5: Delete the Server

```bash
hcloud server delete emception-build
```

**Always delete the server after fetching artifacts.** Hetzner charges by the hour.

## emsdk 5.0.5 Investigation — Why It Failed

### Goal

Eliminate `invoke_*` JS boundary crossings from the simulation output. These functions are Emscripten's setjmp/longjmp wrappers that cause WASM-to-JS-to-WASM roundtrips on every C++ exception handling site.

### What Was Tried

1. Rebuilt Emception LLVM box with emsdk 5.0.5 on Hetzner (Threadripper, 128 cores)
2. Rebuilt sysroot libraries (`libc.a`, `libc++.a`, etc.) with `-fno-exceptions`
3. Patched EmProcess.mjs, LlvmBoxProcess.mjs, BinaryenBoxProcess.mjs for new API

### Why It Failed

**The LLVM box bundles old LLVM (~14/15), not LLVM 19.**

Emception compiles a specific LLVM commit to WASM. When emsdk 5.0.5 (which uses LLVM 23 as the host compiler) builds this old LLVM source, the resulting clang binary has subtle bugs:

- `std::ratio::num` template member becomes inaccessible
- Template instantiation produces incorrect diagnostics  
- The clang binary crashes with "table index is out of bounds" when emitting errors

The sysroot headers (from the emscripten pack, emsdk 3.1.24) are also incompatible with the emsdk 5.0.5-compiled clang. And the emsdk 5.0.5 headers require Clang 19+, which the old LLVM box isn't.

### Key Insight

**The invoke_* overhead is in the simulation output, not the compiler.** It's already addressed by:

- `-fno-exceptions` in clang compilation flags
- `verilated_light.cpp` — minimal Verilator runtime with no C++ exceptions
- emsdk 5.0.5 sysroot libs in `public/wasm/sysroot-lib/` (built with `-fno-exceptions`)

The LLVM box itself doesn't need to be rebuilt with emsdk 5.0.5. The original emsdk 3.1.24 build works correctly.

### Bugs Found Along the Way

| Bug | Symptom | Root Cause |
|-----|---------|------------|
| WASM import `a.aa` not found | `LinkError` on module load | Old `.wasm` paired with new `.mjs` — different import tables |
| `FS error: ESPIPE` | Crash during clang execution | `ErrnoError.name` not set, syscall catch blocks don't catch it |
| Detached ArrayBuffer | `TypeError` on `HEAPU8.fill()` | Memory growth not synced to `Module.HEAPU8` |
| `no member named 'num'` | Clang compilation error | emsdk 3.1.24 headers incompatible with 5.0.5-compiled clang |
| `static_assert(false)` | Clang compilation error | emsdk 5.0.5 headers require Clang 19+, box has LLVM ~14 |

## Architecture Overview

```
User writes Verilog
        │
        ▼
┌─────────────────┐
│ verilator.worker │  verilator_bin.wasm (Emscripten build)
│   Verilog → C++ │  < 1 second
└────────┬────────┘
         │ C++ files
         ▼
┌─────────────────┐
│ compiler.worker  │  Emception (llvm-box.wasm + binaryen-box.wasm)
│    C++ → WASM   │  ~3s incremental, 4 parallel clang sub-workers
└────────┬────────┘
         │ simulation.wasm
         ▼
┌─────────────────┐
│ simulation.worker│  Hot-loads compiled WASM
│   Run/Pause/Step │  ~150 MHz (release) / ~59 MHz (debug+VCD)
└────────┬────────┘
         │ signal values, VCD data
         ▼
   UI (Vue 3 + Monaco + Surfer)
```

## File Inventory

### Critical files (not in git)

| Path | Size | Source |
|------|------|--------|
| `public/emception/packages/emscripten.pack` | 393 MB | Emception build |
| `public/emception/packages/wasm.pack` | 73 MB | Emception build |
| `public/emception/llvm/llvm-box.wasm` | ~60 MB | Emception build |
| `public/emception/llvm/llvm-box.mjs` | ~143 KB | Emception build |
| `public/wasm/verilator_bin.wasm` | ~12 MB | `scripts/build-verilator-wasm.sh` |
| `public/wasm/sysroot-lib/*.a` | ~18 MB | Hetzner build (emsdk 5.0.5) |

### Key source files

| Path | Purpose |
|------|---------|
| `src/workers/compiler.worker.ts` | Orchestrates Emception compilation pipeline |
| `src/workers/clang-worker.ts` | Parallel clang sub-worker |
| `src/workers/simulation.worker.ts` | Runs compiled simulation WASM |
| `src/workers/verilator.worker.ts` | Runs verilator_bin.wasm |
| `src/lib/harness-template.ts` | C++ harness with manual VCD writer |
| `src/lib/verilated-light.ts` | Minimal Verilator runtime (~200 lines) |
| `public/emception/EmProcess.mjs` | Emception process wrapper (patched) |
