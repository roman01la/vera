/**
 * Preloads and caches all heavy assets (packs, WASM binaries, sysroot libs)
 * before the app starts. Shows a loading overlay with progress.
 */

const CACHE_NAME = 'vera-emception-v1'

const ASSETS = [
  // Packs (fetched by Emception workers)
  { url: '/emception/packages/emscripten.pack', label: 'Emscripten sysroot', size: 375 },
  { url: '/emception/packages/wasm.pack', label: 'WASM toolchain', size: 69 },
  { url: '/emception/packages/cpython.pack', label: 'Python runtime', size: 7 },
  // WASM binaries
  { url: '/wasm/llvm-box.wasm', label: 'LLVM/Clang', size: 57 },
  { url: '/emception/llvm/llvm-box.wasm', label: 'LLVM/Clang (emception)', size: 57 },
  { url: '/emception/binaryen/binaryen-box.wasm', label: 'Binaryen', size: 6 },
  { url: '/wasm/verilator_bin.wasm', label: 'Verilator', size: 7 },
  { url: '/wasm/verilator_bin.js', label: 'Verilator JS', size: 0.1 },
  { url: '/wasm/verilator_bin.data', label: 'Verilator data', size: 1.6 },
  { url: '/emception/wasm-package/wasm-package.wasm', label: 'Pack unpacker', size: 0.1 },
  // Sysroot libs
  { url: '/wasm/sysroot-lib/libc.a', label: 'libc', size: 3 },
  { url: '/wasm/sysroot-lib/libc++.a', label: 'libc++', size: 5.8 },
  { url: '/wasm/sysroot-lib/libc++abi.a', label: 'libc++abi', size: 0.9 },
  { url: '/wasm/sysroot-lib/libcompiler_rt.a', label: 'compiler-rt', size: 0.5 },
  { url: '/wasm/sysroot-lib/libdlmalloc.a', label: 'dlmalloc', size: 0.1 },
  // Headers
  { url: '/wasm/verilator-headers.json', label: 'Verilator headers', size: 1.2 },
]

export interface PreloadProgress {
  loaded: number
  total: number
  currentAsset: string
  done: boolean
}

export async function preloadAssets(
  onProgress: (p: PreloadProgress) => void,
): Promise<void> {
  const cache = await caches.open(CACHE_NAME)
  const total = ASSETS.length
  let loaded = 0

  for (const asset of ASSETS) {
    const cached = await cache.match(asset.url)
    if (cached) {
      loaded++
      onProgress({ loaded, total, currentAsset: asset.label + ' (cached)', done: false })
      continue
    }

    onProgress({ loaded, total, currentAsset: asset.label + ` (${asset.size}MB)`, done: false })

    try {
      const response = await fetch(asset.url)
      if (response.ok) {
        await cache.put(asset.url, response)
      }
    } catch {
      // Non-fatal — the worker will fetch on demand
    }

    loaded++
    onProgress({ loaded, total, currentAsset: asset.label, done: false })
  }

  onProgress({ loaded: total, total, currentAsset: '', done: true })
}
