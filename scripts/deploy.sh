#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"

echo "=== Building Vera for production ==="
cd "$ROOT"
node scripts/bundle-sysroot-libs.mjs
node scripts/hash-assets.mjs
npx vite build

echo "=== Assembling deploy directory ==="
rm -rf "$DEPLOY"
mkdir -p "$DEPLOY"

cp -r dist/* "$DEPLOY/"

shopt -s nullglob
mkdir -p "$DEPLOY/wasm"
cp public/wasm/verilator_bin.*.wasm.br "$DEPLOY/wasm/"
cp public/wasm/verilator_bin.*.data    "$DEPLOY/wasm/"
cp public/wasm/sysroot-libs.*.bin      "$DEPLOY/wasm/"

cp -r public/examples "$DEPLOY/examples"

mkdir -p "$DEPLOY/emception/wasm-package" "$DEPLOY/emception/binaryen" "$DEPLOY/emception/packages"
cp public/emception/wasm-package/wasm-package.*.wasm.br "$DEPLOY/emception/wasm-package/"
cp public/emception/binaryen/binaryen-box.*.wasm.br     "$DEPLOY/emception/binaryen/"
# Pack files: include .br and any split parts (.br.0, .br.1, ...). The single
# .br is kept too in case future builds drop a part below the split threshold.
cp public/emception/packages/*.pack.br      "$DEPLOY/emception/packages/" 2>/dev/null || true
cp public/emception/packages/*.pack.br.[0-9]* "$DEPLOY/emception/packages/" 2>/dev/null || true
shopt -u nullglob

# Drop the unsplit merged .br for any asset that was split (it'd exceed the
# 25MB Workers Assets limit). The parts (.br.0, .br.1, ...) cover it.
echo "=== Removing files >25MB (split assets keep their parts) ==="
find "$DEPLOY" -type f -size +25M -exec sh -c 'echo "  $(du -h "$1" | cut -f1) $(basename "$1")"; rm "$1"' _ {} \;

echo "=== Deploy directory ==="
du -sh "$DEPLOY"
echo "$(find "$DEPLOY" -type f | wc -l) files"

echo ""
echo "=== Deploying to Cloudflare ==="
npx wrangler deploy
