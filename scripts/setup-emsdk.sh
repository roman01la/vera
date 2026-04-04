#!/bin/bash
set -euo pipefail

# Installs Emscripten SDK (emsdk) to ~/emsdk
# Run this if you don't already have Emscripten installed.

INSTALL_DIR="${EMSDK_DIR:-$HOME/emsdk}"

if [ -d "$INSTALL_DIR" ]; then
    echo "emsdk already exists at $INSTALL_DIR"
    echo "To update, run: cd $INSTALL_DIR && git pull && ./emsdk install latest && ./emsdk activate latest"
    exit 0
fi

echo "Installing emsdk to $INSTALL_DIR..."

git clone https://github.com/emscripten-core/emsdk.git "$INSTALL_DIR"
cd "$INSTALL_DIR"
./emsdk install latest
./emsdk activate latest

echo ""
echo "emsdk installed. To use it, add this to your shell profile:"
echo "  source $INSTALL_DIR/emsdk_env.sh"
echo ""
echo "Or run it before building:"
echo "  source $INSTALL_DIR/emsdk_env.sh && ./scripts/build-verilator-wasm.sh"
