#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"
R2_BUCKET="vera-assets"
R2_ENDPOINT="https://b49f562ad79d2cfcb9148a2427ee2454.r2.cloudflarestorage.com"

echo "=== Building Vera for production ==="
cd "$ROOT"
npx vite build

echo "=== Assembling deploy directory ==="
rm -rf "$DEPLOY"
mkdir -p "$DEPLOY"

cp -r dist/* "$DEPLOY/"

mkdir -p "$DEPLOY/wasm/sysroot-lib"
cp public/wasm/verilator_bin.js "$DEPLOY/wasm/"
cp public/wasm/verilator_bin.wasm "$DEPLOY/wasm/"
cp public/wasm/verilator_bin.data "$DEPLOY/wasm/"
cp public/wasm/verilator-headers.json "$DEPLOY/wasm/"
cp public/wasm/sysroot-lib/*.a "$DEPLOY/wasm/sysroot-lib/" 2>/dev/null || true

cp -r public/examples "$DEPLOY/examples"

mkdir -p "$DEPLOY/emception/llvm" "$DEPLOY/emception/binaryen" \
         "$DEPLOY/emception/cpython" "$DEPLOY/emception/quicknode" "$DEPLOY/emception/wasm-package" \
         "$DEPLOY/emception/packages"
cp public/emception/*.mjs "$DEPLOY/emception/"
cp public/emception/llvm/*.mjs "$DEPLOY/emception/llvm/" 2>/dev/null || true
cp public/emception/binaryen/*.mjs "$DEPLOY/emception/binaryen/" 2>/dev/null || true
cp public/emception/cpython/*.mjs "$DEPLOY/emception/cpython/" 2>/dev/null || true
cp public/emception/quicknode/*.mjs "$DEPLOY/emception/quicknode/" 2>/dev/null || true
cp public/emception/wasm-package/*.mjs "$DEPLOY/emception/wasm-package/" 2>/dev/null || true
cp public/emception/wasm-package/*.wasm "$DEPLOY/emception/wasm-package/" 2>/dev/null || true
cp public/emception/packages/*.pack.br "$DEPLOY/emception/packages/" 2>/dev/null || true

# Remove files >25MB from deploy (Cloudflare Workers asset limit)
echo "=== Removing large files from deploy ==="
find "$DEPLOY" -type f -size +25M -exec sh -c 'echo "  $(du -h "$1" | cut -f1) $(basename "$1")"; rm "$1"' _ {} \;

echo "=== Deploy directory ==="
du -sh "$DEPLOY"
echo "$(find "$DEPLOY" -type f | wc -l) files"

echo ""
echo "=== Syncing R2 assets ==="
# Use aws s3 sync — only uploads changed files
aws s3 sync public/emception/llvm/ "s3://$R2_BUCKET/emception/llvm/" \
  --endpoint-url "$R2_ENDPOINT" --profile r2 \
  --exclude "*" --include "*.wasm" --size-only

aws s3 sync public/emception/binaryen/ "s3://$R2_BUCKET/emception/binaryen/" \
  --endpoint-url "$R2_ENDPOINT" --profile r2 \
  --exclude "*" --include "*.wasm" --size-only

aws s3 sync public/emception/packages/ "s3://$R2_BUCKET/packages/" \
  --endpoint-url "$R2_ENDPOINT" --profile r2 \
  --exclude "*" --include "*.pack" --size-only

echo ""
echo "=== Deploying to Cloudflare ==="
npx wrangler deploy
