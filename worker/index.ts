// Cloudflare Worker that serves Vera with required COEP/COOP headers
// and reassembles split .pack.br files for large Emception packs.

export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url)

    // Serve .pack requests with Content-Encoding: br
    if (url.pathname.endsWith('.pack') && !url.pathname.endsWith('.pack.br')) {
      const brPath = url.pathname + '.br'

      // Try single .pack.br file first
      const singleResp = await env.ASSETS.fetch(new Request(new URL(brPath, url.origin), request))
      if (singleResp.ok) {
        return new Response(singleResp.body, {
          status: 200,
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

      // Try split chunks: .pack.br.part.aa, .pack.br.part.ab, etc.
      const chunks: Uint8Array[] = []
      for (const suffix of ['aa', 'ab', 'ac', 'ad', 'ae', 'af', 'ag', 'ah']) {
        const chunkUrl = new URL(`${brPath}.part.${suffix}`, url.origin)
        const chunkResp = await env.ASSETS.fetch(new Request(chunkUrl, request))
        if (!chunkResp.ok) break
        chunks.push(new Uint8Array(await chunkResp.arrayBuffer()))
      }

      if (chunks.length > 0) {
        const totalLen = chunks.reduce((sum, c) => sum + c.length, 0)
        const merged = new Uint8Array(totalLen)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.length
        }
        return new Response(merged, {
          status: 200,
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
    }

    // Serve all other static assets
    const response = await env.ASSETS.fetch(request)

    const headers = new Headers(response.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    headers.set('Cross-Origin-Resource-Policy', 'same-origin')
    headers.set('X-Vera-Worker', 'true')

    if (url.pathname.endsWith('.mjs')) {
      headers.set('Content-Type', 'application/javascript')
    } else if (url.pathname.endsWith('.wasm')) {
      headers.set('Content-Type', 'application/wasm')
    }

    // Cache static assets aggressively
    if (url.pathname.match(/\.(wasm|mjs|js|css|a|json|pack\.br)$/)) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    }

    return new Response(response.body, { status: response.status, headers })
  },
}
