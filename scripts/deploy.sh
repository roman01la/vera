#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"

echo "=== Building Vera for production ==="
cd "$ROOT"
npx vite build

echo "=== Assembling deploy directory ==="
rm -rf "$DEPLOY"
mkdir -p "$DEPLOY"

# Copy Vite build output
cp -r dist/* "$DEPLOY/"

# Copy WASM artifacts (Verilator binary + sysroot libs + headers bundle)
mkdir -p "$DEPLOY/wasm/sysroot-lib"
cp public/wasm/verilator_bin.js "$DEPLOY/wasm/"
cp public/wasm/verilator_bin.wasm "$DEPLOY/wasm/"
cp public/wasm/verilator_bin.data "$DEPLOY/wasm/"
cp public/wasm/verilator-headers.json "$DEPLOY/wasm/"
cp public/wasm/sysroot-lib/*.a "$DEPLOY/wasm/sysroot-lib/" 2>/dev/null || true

# Copy example files
cp -r public/examples "$DEPLOY/examples"

# Copy Emception JS/WASM modules (small files only — no .pack files)
mkdir -p "$DEPLOY/emception/llvm" "$DEPLOY/emception/binaryen" "$DEPLOY/emception/brotli" \
         "$DEPLOY/emception/cpython" "$DEPLOY/emception/quicknode" "$DEPLOY/emception/wasm-package" \
         "$DEPLOY/emception/packages"
cp public/emception/*.mjs "$DEPLOY/emception/"
cp public/emception/llvm/*.mjs "$DEPLOY/emception/llvm/" 2>/dev/null || true
cp public/emception/binaryen/*.mjs "$DEPLOY/emception/binaryen/" 2>/dev/null || true
cp public/emception/brotli/*.mjs "$DEPLOY/emception/brotli/" 2>/dev/null || true
cp public/emception/brotli/*.wasm "$DEPLOY/emception/brotli/" 2>/dev/null || true
cp public/emception/cpython/*.mjs "$DEPLOY/emception/cpython/" 2>/dev/null || true
cp public/emception/quicknode/*.mjs "$DEPLOY/emception/quicknode/" 2>/dev/null || true
cp public/emception/wasm-package/*.mjs "$DEPLOY/emception/wasm-package/" 2>/dev/null || true
cp public/emception/wasm-package/*.wasm "$DEPLOY/emception/wasm-package/" 2>/dev/null || true

# Copy only .pack.br files (compressed, ~67MB total) — NOT the uncompressed .pack files
cp public/emception/packages/*.pack.br "$DEPLOY/emception/packages/"

echo "=== Deploy directory ready ==="
du -sh "$DEPLOY"
find "$DEPLOY" -type f | wc -l
echo "files"

echo ""
echo "=== Deploying to Cloudflare ==="
npx wrangler deploy
