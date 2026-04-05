#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"
R2_BUCKET="vera-assets"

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

# Copy Emception JS/WASM modules (small files only — no .pack or large .wasm files)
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

# Copy only .pack.br files (compressed) — NOT the uncompressed .pack files
cp public/emception/packages/*.pack.br "$DEPLOY/emception/packages/"

# Remove files >25MB from deploy (Cloudflare Workers asset limit) — these go to R2
echo "=== Removing large files from deploy (will upload to R2) ==="
LARGE_FILES=()
while IFS= read -r f; do
  LARGE_FILES+=("$f")
  echo "  Removing $(du -h "$f" | cut -f1) $(basename "$f")"
  rm "$f"
done < <(find "$DEPLOY" -type f -size +25M)

echo "=== Deploy directory ready ==="
du -sh "$DEPLOY"
find "$DEPLOY" -type f | wc -l
echo "files"

echo ""
echo "=== Uploading large files to R2 ==="
# Upload WASM binaries to R2 (>25MB assets)
for f in public/emception/llvm/llvm-box.wasm public/emception/binaryen/binaryen-box.wasm; do
  if [ -f "$f" ]; then
    key="${f#public/}"
    echo "  Uploading $key ($(du -h "$f" | cut -f1))"
    npx wrangler r2 object put "$R2_BUCKET/$key" --file "$f" --content-type "application/wasm" --remote
  fi
done

# Upload pack files to R2 (served by the worker)
# Skip files >300MB (wrangler upload limit) — upload those manually via dashboard
for f in public/emception/packages/*.pack; do
  if [ -f "$f" ]; then
    size=$(stat -f%z "$f" 2>/dev/null || stat -c%s "$f" 2>/dev/null)
    if [ "$size" -gt 314572800 ]; then
      echo "  Skipping $(basename "$f") ($(du -h "$f" | cut -f1) > 300MB limit, upload via R2 dashboard)"
      continue
    fi
    key="packages/$(basename "$f")"
    echo "  Uploading $key ($(du -h "$f" | cut -f1))"
    npx wrangler r2 object put "$R2_BUCKET/$key" --file "$f" --content-type "application/octet-stream" --remote
  fi
done

echo ""
echo "=== Deploying to Cloudflare ==="
npx wrangler deploy
