#!/bin/bash
set -euo pipefail

# Cloud-init script for building Emception on Hetzner
# Runs as root on a fresh Ubuntu 24.04 server

export DEBIAN_FRONTEND=noninteractive

echo "=== Installing dependencies ==="
apt-get update
apt-get install -y git cmake ninja-build python3 python3-pip docker.io curl

# Start Docker
systemctl start docker
systemctl enable docker

echo "=== Cloning Emception ==="
cd /root
git clone https://github.com/jprendes/emception.git
cd emception

echo "=== Building Emception (this takes ~30-60 minutes) ==="
# Emception uses Docker for its build
make -j$(nproc) 2>&1 | tee /root/emception-build.log

echo "=== Build complete ==="

# Package the artifacts
echo "=== Packaging artifacts ==="
mkdir -p /root/artifacts

# The key outputs are in the build directory
# Find and copy all WASM artifacts needed for browser use
if [ -d "build" ]; then
  cd build
  # Copy all .wasm, .mjs, .js, .data files
  find . -name "*.wasm" -o -name "*.mjs" -o -name "*.js" -o -name "*.data" | while read f; do
    mkdir -p "/root/artifacts/$(dirname "$f")"
    cp "$f" "/root/artifacts/$f"
  done
  cd /root/emception
fi

# Also try the packs directory if it exists
if [ -d "packs" ]; then
  cp -r packs /root/artifacts/
fi

# Create a tarball
cd /root
tar czf emception-artifacts.tar.gz artifacts/

echo "=== Artifacts packaged: /root/emception-artifacts.tar.gz ==="
ls -lh /root/emception-artifacts.tar.gz

# Signal completion
touch /root/BUILD_COMPLETE
echo "BUILD_COMPLETE" > /root/build-status.txt
