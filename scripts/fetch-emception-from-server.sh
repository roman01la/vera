#!/bin/bash
set -euo pipefail

# Fetch Emception artifacts from the Hetzner build server
# Usage: ./scripts/fetch-emception-from-server.sh <server-ip>

SERVER="${1:-168.119.115.141}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
EMCEPTION_DIR="$ROOT_DIR/public/emception"

echo "=== Checking build status on $SERVER ==="
if ! ssh -o ConnectTimeout=5 "root@$SERVER" "test -f /root/BUILD_COMPLETE" 2>/dev/null; then
    echo "Build not complete yet. Checking progress..."
    ssh "root@$SERVER" "tail -5 /root/emception-build.log" 2>/dev/null || true
    exit 1
fi

echo "=== Build complete! Fetching artifacts ==="

mkdir -p "$EMCEPTION_DIR"

# The key artifacts from Emception's build/emception/ directory:
# 1. JavaScript modules (API layer)
# 2. WASM modules (llvm-box, binaryen-box, brotli)
# 3. Data packages (sysroot, headers, etc.)

# Rsync the entire build/emception directory
echo "Syncing artifacts..."
rsync -avz --progress \
    "root@$SERVER:/root/emception/build/emception/" \
    "$EMCEPTION_DIR/"

echo ""
echo "=== Artifacts fetched to $EMCEPTION_DIR ==="
echo "Contents:"
find "$EMCEPTION_DIR" -type f | head -30
echo ""
du -sh "$EMCEPTION_DIR"
