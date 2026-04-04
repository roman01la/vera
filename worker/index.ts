// Cloudflare Worker for Vera
// - Serves .pack requests from R2 with Content-Encoding: br
// - COEP/COOP headers set via _headers file on static assets

interface Env {
  ASSETS: Fetcher
  R2: R2Bucket
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    // Serve .pack requests from R2 (brotli-compressed, browser decompresses)
    if (url.pathname.endsWith('.pack') && !url.pathname.endsWith('.pack.br')) {
      const key = 'packages/' + url.pathname.split('/').pop() + '.br'
      try {
        const obj = await env.R2.get(key)
        if (obj) {
          return new Response(obj.body, {
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Encoding': 'br',
              'Cross-Origin-Opener-Policy': 'same-origin',
              'Cross-Origin-Embedder-Policy': 'require-corp',
              'Cross-Origin-Resource-Policy': 'same-origin',
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          })
        }
        return new Response(`R2 object not found: ${key}`, { status: 404 })
      } catch (e) {
        return new Response(`R2 error: ${e}`, { status: 500 })
      }
    }

    // Everything else: serve from static assets
    return env.ASSETS.fetch(request)
  },
}
