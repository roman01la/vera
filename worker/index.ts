// Cloudflare Worker for Vera
// Serves .pack files from R2, reassembles split chunks for emscripten.pack

interface Env {
  ASSETS: Fetcher
  R2: R2Bucket
}

// Required on ALL responses for SharedArrayBuffer support
const CROSS_ORIGIN_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

const PACK_HEADERS = {
  'Content-Type': 'application/octet-stream',
  ...CROSS_ORIGIN_HEADERS,
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'public, max-age=31536000, immutable',
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    // Serve large WASM files from R2 (>25MB, can't be in Workers assets)
    // /wasm/llvm-box.wasm is fetched by clang sub-workers — maps to emception/llvm/llvm-box.wasm in R2
    if (url.pathname === '/wasm/llvm-box.wasm') {
      const obj = await env.R2.get('emception/llvm/llvm-box.wasm')
      if (obj) {
        return new Response(obj.body, {
          headers: { ...PACK_HEADERS, 'Content-Type': 'application/wasm' },
        })
      }
      return new Response('Not found', { status: 404 })
    }

    if (url.pathname.match(/\/emception\/(llvm|binaryen)\/.*\.wasm$/)) {
      const key = url.pathname.replace(/^\//, '')
      const obj = await env.R2.get(key)
      if (obj) {
        return new Response(obj.body, {
          headers: {
            ...PACK_HEADERS,
            'Content-Type': 'application/wasm',
          },
        })
      }
      return new Response('Not found', { status: 404 })
    }

    if (url.pathname.endsWith('.pack') && !url.pathname.endsWith('.pack.br')) {
      const filename = url.pathname.split('/').pop()!

      // Try single file first (wasm.pack, cpython.pack)
      const obj = await env.R2.get('packages/' + filename)
      if (obj) {
        return new Response(obj.body, { headers: PACK_HEADERS })
      }

      // Try reassembling chunks (emscripten.pack → emscripten.pack.part.aa + ab + ac + ad)
      const chunks: ReadableStream[] = []
      for (const suffix of ['aa', 'ab', 'ac', 'ad', 'ae', 'af']) {
        const chunk = await env.R2.get(`packages/${filename}.part.${suffix}`)
        if (!chunk) break
        chunks.push(chunk.body)
      }

      if (chunks.length > 0) {
        // Concatenate all chunk streams into one response
        let chunkIdx = 0
        let reader: ReadableStreamDefaultReader | null = null
        const merged = new ReadableStream({
          async pull(controller) {
            while (chunkIdx < chunks.length) {
              if (!reader) reader = chunks[chunkIdx].getReader()
              const { done, value } = await reader.read()
              if (done) {
                reader = null
                chunkIdx++
                continue
              }
              controller.enqueue(value)
              return
            }
            controller.close()
          },
        })
        return new Response(merged, { headers: PACK_HEADERS })
      }

      return new Response('Not found', { status: 404 })
    }

    // Serve static assets with COOP/COEP headers (required for SharedArrayBuffer)
    const response = await env.ASSETS.fetch(request)
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: {
        ...Object.fromEntries(response.headers),
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    })
  },
}
