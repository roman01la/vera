/**
 * Preloads heavy assets before the app starts.
 * - Small files (<10MB) → Cache API
 * - Large files (>10MB) → OPFS (Cache API can fail/be slow on huge files)
 */

import { opfsHas, opfsWriteStream } from './opfs-store'

const CACHE_NAME = 'vera-emception-v1'

// All .wasm and .pack files go to OPFS — Cache API for everything else
function shouldUseOpfs(url: string): boolean {
  return url.endsWith('.wasm') || url.endsWith('.pack')
}

// Ordered small → large so progress bar moves early
const ASSETS = [
  { url: '/wasm/verilator_bin.js', label: 'Verilator JS', size: 0.1 },
  { url: '/wasm/verilator_bin.data', label: 'Verilator data', size: 1.6 },
  { url: '/emception/wasm-package/wasm-package.wasm', label: 'Pack unpacker', size: 0.1 },
  { url: '/wasm/sysroot-lib/libdlmalloc.a', label: 'dlmalloc', size: 0.1 },
  { url: '/wasm/sysroot-lib/libcompiler_rt.a', label: 'compiler-rt', size: 0.5 },
  { url: '/wasm/sysroot-lib/libc++abi.a', label: 'libc++abi', size: 0.9 },
  { url: '/wasm/verilator-headers.json', label: 'Verilator headers', size: 1.2 },
  { url: '/wasm/sysroot-lib/libc.a', label: 'libc', size: 3 },
  { url: '/wasm/sysroot-lib/libc++.a', label: 'libc++', size: 5.8 },
  { url: '/emception/binaryen/binaryen-box.wasm', label: 'Binaryen', size: 6 },
  { url: '/wasm/verilator_bin.wasm', label: 'Verilator', size: 7 },
  { url: '/wasm/llvm-box.wasm', label: 'LLVM/Clang', size: 57 },
  { url: '/emception/llvm/llvm-box.wasm', label: 'LLVM/Clang (emception)', size: 57 },
  { url: '/emception/packages/wasm.pack', label: 'WASM toolchain', size: 69 },
  { url: '/emception/packages/emscripten.pack', label: 'Emscripten sysroot', size: 375 },
]

export interface PreloadProgress {
  loaded: number
  total: number
  currentAsset: string
  bytes?: string
  done: boolean
}

export async function preloadAssets(
  onProgress: (p: PreloadProgress) => void,
): Promise<void> {
  const cache = await caches.open(CACHE_NAME)
  const total = ASSETS.length
  let loaded = 0

  for (const asset of ASSETS) {
    const useOpfs = shouldUseOpfs(asset.url)

    // Check if already stored
    if (useOpfs) {
      if (await opfsHas(asset.url)) {
        loaded++
        onProgress({ loaded, total, currentAsset: asset.label + ' (cached)', done: false })
        continue
      }
    } else {
      const cached = await cache.match(asset.url)
      if (cached) {
        loaded++
        onProgress({ loaded, total, currentAsset: asset.label + ' (cached)', done: false })
        continue
      }
    }

    onProgress({ loaded, total, currentAsset: asset.label, done: false })

    try {
      const response = await fetch(asset.url)
      if (response.ok) {
        if (useOpfs) {
          await opfsWriteStream(asset.url, response, (received) => {
            const mb = (received / 1048576).toFixed(0)
            onProgress({ loaded, total, currentAsset: asset.label, bytes: `${mb} / ${asset.size} MB`, done: false })
          })
        } else {
          await cache.put(asset.url, response)
        }
      }
    } catch {
      // Non-fatal
    }

    loaded++
    onProgress({ loaded, total, currentAsset: asset.label, done: false })
  }

  onProgress({ loaded: total, total, currentAsset: '', done: true })
}
