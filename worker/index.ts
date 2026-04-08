// Cloudflare Worker for Vera.
// All assets are served by Workers Assets — large brotli-compressed files
// are split into <25 MB parts at build time so nothing needs R2.

interface Env {
  ASSETS: Fetcher
}

const CROSS_ORIGIN_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

const IMMUTABLE = 'public, max-age=31536000, immutable'

// Hashed asset filenames look like `name.<10 hex>.ext` (optionally with .br
// or a numeric .N part suffix).
const HASHED_RE = /\.[a-f0-9]{10}\.[a-z0-9]+(\.br)?(\.\d+)?$/

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname

    const response = await env.ASSETS.fetch(request)
    const headers = new Headers(response.headers)
    Object.entries(CROSS_ORIGIN_HEADERS).forEach(([k, v]) => headers.set(k, v))
    if (path.startsWith('/assets/') || HASHED_RE.test(path)) {
      headers.set('Cache-Control', IMMUTABLE)
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  },
}
