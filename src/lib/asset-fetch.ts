/**
 * Fetches a runtime asset by logical path. Handles brotli decompression for
 * `.br` URLs (via brotli-wasm) and caches the *decompressed* bytes in OPFS so
 * we only pay the decode cost once.
 */
import { ASSET_URLS, ASSETS_BY_URL } from './asset-urls'
import { opfsRead, opfsWriteStream } from './opfs-store'

// Capture the original fetch BEFORE any code installs an override that calls
// back into this module — otherwise installAssetFetchOverride() would create
// infinite recursion.
const origFetch: typeof fetch = globalThis.fetch.bind(globalThis)

// Load brotli-wasm lazily so its `brotli_wasm_bg.wasm` fetch goes through the
// installed asset-fetch override (and thus through OPFS). A static import
// would kick off that fetch at module-load time, before the override is in
// place.
interface BrotliModule { decompress(input: Uint8Array): Uint8Array }
let brotliReady: Promise<BrotliModule> | null = null
function getBrotli(): Promise<BrotliModule> {
  if (!brotliReady) {
    brotliReady = import('brotli-wasm').then(m => m.default as unknown as Promise<BrotliModule>)
  }
  return brotliReady
}

/**
 * Install a global fetch override that routes `.wasm` / `.pack` / `.br`
 * requests through fetchAssetByUrl, so they get cached in OPFS — including
 * brotli-wasm's own bundled `brotli_wasm_bg-*.wasm` chunk that Vite emits.
 */
export function installAssetFetchOverride(): void {
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL ? input.href : input.url
    if (
      rawUrl.endsWith('.br') ||
      rawUrl.endsWith('.wasm') ||
      rawUrl.endsWith('.pack') ||
      rawUrl.endsWith('.data')
    ) {
      return fetchAssetByUrl(rawUrl)
    }
    return origFetch(input, init)
  }
}

/** OPFS key for an asset — always the *decompressed* hashed path */
function opfsKeyForUrl(url: string): string {
  return url.endsWith('.br') ? url.slice(0, -3) : url
}

/** Returns the URL the worker/preloader should fetch (the .br variant if compressed) */
export function networkUrl(logical: string): string {
  return ASSET_URLS[logical] ?? logical
}

/** Returns the OPFS key (decompressed-name) for a logical path */
export function opfsKey(logical: string): string {
  return opfsKeyForUrl(networkUrl(logical))
}

export interface FetchProgress {
  received: number
  total: number
  phase: 'download' | 'decompress' | 'persist'
}

/**
 * Fetch + (optionally) decompress + cache an asset, returning the raw bytes.
 * If already cached in OPFS, returns immediately from disk.
 */
export async function fetchAsset(
  logical: string,
  origin = '',
  onProgress?: (p: FetchProgress) => void,
): Promise<Uint8Array> {
  const url = networkUrl(logical)
  const key = opfsKeyForUrl(url)

  const cached = await opfsRead(key)
  if (cached) return new Uint8Array(await cached.arrayBuffer())

  const entry = ASSETS_BY_URL[url]
  let bytes: Uint8Array
  if (entry?.parts && entry.parts.length > 0) {
    bytes = await fetchPartsParallel(entry.parts, origin, entry.size, onProgress)
  } else {
    bytes = await fetchSingle(`${origin}${url}`, onProgress)
  }

  if (url.endsWith('.br')) {
    onProgress?.({ received: bytes.length, total: bytes.length, phase: 'decompress' })
    const brotli = await getBrotli()
    bytes = brotli.decompress(bytes)
  }

  try {
    onProgress?.({ received: bytes.length, total: bytes.length, phase: 'persist' })
    await opfsWriteStream(key, new Response(bytes))
  } catch { /* non-fatal */ }

  return bytes
}

/** Convenience: fetch and return as a Response (for fetch-override use cases) */
export async function fetchAssetAsResponse(logical: string, origin = ''): Promise<Response> {
  const bytes = await fetchAsset(logical, origin)
  return bytesToResponse(bytes, logical.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
}

async function fetchSingle(
  url: string,
  onProgress?: (p: FetchProgress) => void,
): Promise<Uint8Array> {
  const resp = await origFetch(url)
  if (!resp.ok) throw new Error(`Failed to fetch ${url}: ${resp.status}`)
  const total = Number(resp.headers.get('Content-Length') ?? 0)
  if (!resp.body || !onProgress) return new Uint8Array(await resp.arrayBuffer())

  const reader = resp.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    onProgress({ received, total, phase: 'download' })
  }
  const out = new Uint8Array(received)
  let off = 0
  for (const c of chunks) { out.set(c, off); off += c.length }
  return out
}

async function fetchPartsParallel(
  partUrls: string[],
  origin: string,
  total: number,
  onProgress?: (p: FetchProgress) => void,
): Promise<Uint8Array> {
  const partsReceived = new Array<number>(partUrls.length).fill(0)
  const reportProgress = () => {
    if (!onProgress) return
    const received = partsReceived.reduce((s, n) => s + n, 0)
    onProgress({ received, total, phase: 'download' })
  }
  const partBytes = await Promise.all(
    partUrls.map(async (partUrl, i) => {
      const resp = await origFetch(`${origin}${partUrl}`)
      if (!resp.ok) throw new Error(`Failed to fetch ${partUrl}: ${resp.status}`)
      if (!resp.body) {
        const buf = new Uint8Array(await resp.arrayBuffer())
        partsReceived[i] = buf.length
        reportProgress()
        return buf
      }
      const reader = resp.body.getReader()
      const chunks: Uint8Array[] = []
      let received = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        received += value.length
        partsReceived[i] = received
        reportProgress()
      }
      const out = new Uint8Array(received)
      let off = 0
      for (const c of chunks) { out.set(c, off); off += c.length }
      return out
    }),
  )
  const totalLen = partBytes.reduce((s, b) => s + b.length, 0)
  const merged = new Uint8Array(totalLen)
  let off = 0
  for (const b of partBytes) { merged.set(b, off); off += b.length }
  return merged
}

function bytesToResponse(bytes: Uint8Array, contentType: string): Response {
  const buf = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buf).set(bytes)
  return new Response(buf, { headers: { 'Content-Type': contentType } })
}

/**
 * Fetch a URL through OPFS + brotli pipeline, intended for use inside worker
 * fetch overrides where we only have the URL (not the logical name).
 *
 * - Hits OPFS by the decompressed hashed path.
 * - On miss, downloads, decompresses if `.br`, persists, returns Response.
 */
export async function fetchAssetByUrl(url: string): Promise<Response> {
  const origin = (typeof self !== 'undefined' && self.location?.origin) || ''
  const urlObj = new URL(url, origin || 'http://localhost')
  const path = urlObj.pathname
  const opfsP = path.endsWith('.br') ? path.slice(0, -3) : path

  const cached = await opfsRead(opfsP)
  if (cached) return cached

  // If this URL is a known multi-part asset, fetch parts in parallel and concat
  const entry = ASSETS_BY_URL[path] ?? ASSETS_BY_URL[url]
  let bytes: Uint8Array
  if (entry?.parts && entry.parts.length > 0) {
    bytes = await fetchPartsParallel(entry.parts, urlObj.origin, entry.size)
  } else {
    const resp = await origFetch(url)
    if (!resp.ok) return resp
    bytes = new Uint8Array(await resp.arrayBuffer())
  }

  if (path.endsWith('.br')) {
    const brotli = await getBrotli()
    bytes = brotli.decompress(bytes)
  }
  try { await opfsWriteStream(opfsP, new Response(bytes)) } catch { /* non-fatal */ }

  const ct = opfsP.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
  return bytesToResponse(bytes, ct)
}
