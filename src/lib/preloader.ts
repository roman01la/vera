/**
 * Preloads heavy assets before the app starts. Caches decompressed bytes in
 * OPFS via fetchAsset. Progress is reported as bytes-downloaded / total-bytes
 * across all assets.
 */

import { fetchAsset, opfsKey } from './asset-fetch'
import { opfsHas } from './opfs-store'
import { assetSize } from './asset-urls'

// Ordered small → large so the bar moves quickly at first
const ENTRIES: Array<{ logical: string; label: string }> = [
  { logical: '/wasm/verilator_bin.data',                       label: 'Verilator data' },
  { logical: '/emception/wasm-package/wasm-package.wasm',      label: 'Pack unpacker' },
  { logical: '/wasm/sysroot-libs.bin',                         label: 'Sysroot libs' },
  { logical: '/emception/binaryen/binaryen-box.wasm',          label: 'Binaryen' },
  { logical: '/wasm/verilator_bin.wasm',                       label: 'Verilator' },
  { logical: '/wasm/llvm-box.wasm',                            label: 'LLVM/Clang' },
  { logical: '/emception/packages/wasm.pack',                  label: 'WASM toolchain' },
  { logical: '/emception/packages/emscripten.pack',            label: 'Emscripten sysroot' },
]

const ASSETS = ENTRIES.map(e => ({ ...e, bytes: assetSize(e.logical) }))
const TOTAL_BYTES = ASSETS.reduce((s, a) => s + a.bytes, 0)

function fmtMB(n: number): string {
  return (n / 1048576).toFixed(0)
}

export interface PreloadProgress {
  receivedBytes: number
  totalBytes: number
  fraction: number
  currentAsset: string
  done: boolean
}

export async function preloadAssets(
  onProgress: (p: PreloadProgress) => void,
): Promise<void> {
  let receivedBytes = 0

  const emit = (currentAsset: string) => {
    onProgress({
      receivedBytes,
      totalBytes: TOTAL_BYTES,
      fraction: Math.min(1, receivedBytes / TOTAL_BYTES),
      currentAsset,
      done: false,
    })
  }

  for (const asset of ASSETS) {
    if (await opfsHas(opfsKey(asset.logical))) {
      receivedBytes += asset.bytes
      emit(asset.label + ' (cached)')
      continue
    }

    let perAsset = 0
    emit(asset.label)

    try {
      await fetchAsset(asset.logical, '', (p) => {
        if (p.phase === 'download') {
          const delta = p.received - perAsset
          perAsset = p.received
          receivedBytes += delta
          emit(`${asset.label} — ${fmtMB(perAsset)} / ${fmtMB(asset.bytes)} MB`)
        } else if (p.phase === 'decompress') {
          emit(`${asset.label} — decompressing`)
        } else if (p.phase === 'persist') {
          emit(`${asset.label} — saving`)
        }
      })
      // Reconcile in case the actual size differs from the estimate
      if (perAsset !== asset.bytes) {
        receivedBytes += asset.bytes - perAsset
      }
    } catch {
      // Non-fatal — count as fully received so the bar still completes
      receivedBytes += asset.bytes - perAsset
    }
    emit(asset.label)
  }

  onProgress({
    receivedBytes: TOTAL_BYTES,
    totalBytes: TOTAL_BYTES,
    fraction: 1,
    currentAsset: '',
    done: true,
  })
}
