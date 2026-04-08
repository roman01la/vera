/**
 * Maps logical asset paths to their hashed URL, (compressed) byte size, and
 * optional list of part URLs (for assets that are split to fit under the
 * Workers Assets 25 MB per-file limit).
 */
import manifest from '../wasm-bundle/asset-urls.json'

export interface AssetEntry {
  url: string
  size: number
  parts?: string[]
}

const ASSETS = manifest as Record<string, AssetEntry>

export const ASSET_URLS: Record<string, string> = Object.fromEntries(
  Object.entries(ASSETS).map(([k, v]) => [k, v.url]),
)

export const ASSET_SIZES: Record<string, number> = Object.fromEntries(
  Object.entries(ASSETS).map(([k, v]) => [k, v.size]),
)

// Reverse map: hashed URL → entry, for fetch overrides that only see URLs
export const ASSETS_BY_URL: Record<string, AssetEntry> = Object.fromEntries(
  Object.values(ASSETS).map(v => [v.url, v]),
)

export function assetUrl(logical: string): string {
  return ASSET_URLS[logical] ?? logical
}

export function assetSize(logical: string): number {
  return ASSET_SIZES[logical] ?? 0
}
