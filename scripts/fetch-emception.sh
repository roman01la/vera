#!/usr/bin/env bash
#
# fetch-emception.sh — Download or build Emception artifacts for Vera
#
# Emception (https://github.com/jprendes/emception) compiles C/C++ to WASM
# entirely in the browser using llvm-box (clang + lld + llvm tools) and
# binaryen-box, all compiled to WebAssembly themselves.
#
# ARTIFACTS NEEDED IN public/emception/:
#
#   llvm-box.wasm          — LLVM toolchain (clang, lld, llvm-ar, llvm-nm, etc.)
#                            compiled to WASM. This is the main ~40MB binary.
#   llvm-box.mjs           — JS loader/glue for llvm-box.wasm
#   binaryen-box.wasm      — Binaryen tools (wasm-opt, wasm-as, etc.) as WASM
#   binaryen-box.mjs       — JS loader/glue for binaryen-box.wasm
#   wasm-package.wasm      — Archive unpacker for preloaded filesystem packs
#   wasm-package.mjs       — JS loader for wasm-package
#   brotli.wasm            — Brotli decompressor (decompresses .pack.br files)
#   brotli.mjs             — JS loader for brotli
#   packages/*.pack.br     — Brotli-compressed filesystem packs containing:
#     - emscripten sysroot (headers + libs for wasm32-emscripten target)
#     - emscripten system includes (libc++, compiler-rt, etc.)
#     - wasm/ directory with the .wasm binaries for llvm-box and binaryen-box
#
# BUILD FROM SOURCE:
#   Building Emception from source requires Docker and takes a long time
#   (it builds LLVM/Clang targeting WASM). The process is:
#
#     git clone https://github.com/jprendes/emception.git
#     cd emception
#     ./build-with-docker.sh
#
#   This produces all artifacts in build/emception/.
#
# ALTERNATIVE — Use the live demo artifacts:
#   The Emception demo at https://jprendes.github.io/emception/ hosts
#   pre-built artifacts. This script attempts to fetch them.
#
# For Vera's use case (compiling Verilator C++ output to standalone WASM),
# we primarily need llvm-box (clang + wasm-ld) plus the wasm32 sysroot.
# We do NOT need the full emcc Python pipeline — we drive clang directly.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DEST="$PROJECT_DIR/public/emception"

EMCEPTION_DEMO_BASE="https://jprendes.github.io/emception"

mkdir -p "$DEST"

echo "=== Emception Artifact Fetcher ==="
echo ""
echo "Target directory: $DEST"
echo ""

# Check if artifacts already exist
if [ -f "$DEST/llvm-box.mjs" ] && [ -f "$DEST/llvm-box.wasm" ]; then
    echo "Emception artifacts already present in $DEST"
    echo "Delete the directory and re-run to re-fetch."
    exit 0
fi

echo "NOTE: Emception artifacts must be built from source using Docker."
echo ""
echo "To build Emception artifacts:"
echo ""
echo "  1. Clone Emception:"
echo "     git clone https://github.com/jprendes/emception.git /tmp/emception-build"
echo ""
echo "  2. Build with Docker (this takes a long time — builds LLVM for WASM):"
echo "     cd /tmp/emception-build"
echo "     ./build-with-docker.sh"
echo ""
echo "  3. Copy artifacts to public/emception/:"
echo "     cp /tmp/emception-build/build/emception/llvm/llvm-box.mjs $DEST/"
echo "     cp /tmp/emception-build/build/emception/binaryen/binaryen-box.mjs $DEST/"
echo "     cp /tmp/emception-build/build/emception/brotli/brotli.{mjs,wasm} $DEST/"
echo "     cp /tmp/emception-build/build/emception/wasm-package/wasm-package.{mjs,wasm} $DEST/"
echo "     cp -r /tmp/emception-build/build/emception/packages $DEST/"
echo ""
echo "     # The .wasm files for llvm-box and binaryen-box are inside the"
echo "     # 'wasm' package and get unpacked at runtime, but for direct"
echo "     # loading you can also copy them:"
echo "     cp /tmp/emception-build/build/llvm/bin/llvm-box.wasm $DEST/"
echo "     cp /tmp/emception-build/build/binaryen/bin/binaryen-box.wasm $DEST/"
echo ""
echo "  4. The src/*.mjs files from the Emception repo are the runtime API."
echo "     They are bundled into Vera's TypeScript code and do not need"
echo "     to be copied separately."
echo ""

# Create a marker file documenting what's expected
cat > "$DEST/ARTIFACTS.md" << 'MARKER'
# Emception Artifacts

This directory should contain pre-built Emception WASM artifacts.
See scripts/fetch-emception.sh for build instructions.

## Required files

### Core WASM modules
- `llvm-box.wasm` — LLVM toolchain (clang, lld, etc.) compiled to WASM (~40MB)
- `binaryen-box.wasm` — Binaryen tools compiled to WASM (~5MB)

### JS loaders (Emscripten glue)
- `llvm-box.mjs` — JS module that loads llvm-box.wasm
- `binaryen-box.mjs` — JS module that loads binaryen-box.wasm
- `brotli.mjs` / `brotli.wasm` — Brotli decompressor
- `wasm-package.mjs` / `wasm-package.wasm` — Archive unpacker

### Filesystem packs
- `packages/*.pack.br` — Brotli-compressed filesystem archives containing
  the Emscripten sysroot, system headers, and libraries needed for
  compiling C++ to wasm32.

## What Vera uses

For compiling Verilator's C++ output to standalone WASM, Vera needs:
1. **clang** (from llvm-box) — C++ compiler targeting wasm32
2. **wasm-ld** (from llvm-box) — WebAssembly linker
3. **wasm-opt** (from binaryen-box) — Optional WASM optimizer
4. **Sysroot** — wasm32-emscripten headers and static libraries

Vera drives clang and wasm-ld directly (not through emcc/Python),
which simplifies the dependency chain.
MARKER

echo "Created $DEST/ARTIFACTS.md with documentation."
echo ""
echo "For development without real Emception artifacts, Vera includes"
echo "a mock/stub implementation that simulates the compilation pipeline."
