/**
 * Loads the concatenated sysroot-libs.bin and slices it into individual .a
 * libraries using the offsets in sysroot-libs.json. The bin is cached in OPFS
 * (large enough that the Cache API isn't ideal) so subsequent loads are free.
 */
import { opfsRead, opfsWriteStream } from './opfs-store'
import sysrootManifest from '../wasm-bundle/sysroot-libs.json'
import { assetUrl } from './asset-urls'

export const SYSROOT_BIN_URL = assetUrl('/wasm/sysroot-libs.bin')

export interface SysrootManifest {
  totalSize: number
  files: Record<string, { offset: number; length: number }>
}

export async function loadSysrootLibs(origin = ''): Promise<Record<string, Uint8Array>> {
  const manifest = sysrootManifest as SysrootManifest

  // Try OPFS first
  let buffer: ArrayBuffer
  const opfsResp = await opfsRead(SYSROOT_BIN_URL)
  if (opfsResp) {
    buffer = await opfsResp.arrayBuffer()
  } else {
    // Not in OPFS yet — fetch and persist so subsequent loads are free
    const resp = await fetch(`${origin}${SYSROOT_BIN_URL}`)
    buffer = await resp.arrayBuffer()
    try {
      await opfsWriteStream(SYSROOT_BIN_URL, new Response(buffer))
    } catch { /* non-fatal */ }
  }

  const bytes = new Uint8Array(buffer)
  const out: Record<string, Uint8Array> = {}
  for (const [name, { offset, length }] of Object.entries(manifest.files)) {
    out[name] = bytes.subarray(offset, offset + length)
  }
  return out
}
