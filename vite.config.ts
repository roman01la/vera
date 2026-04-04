import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'

const crossOriginHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [
    vue(),
    // Serve Emception files from public/emception/ with correct headers.
    // - .mjs files: served as ES modules (bypasses Vite's public/ import block)
    // - .wasm/.data: served with CORP header (required by COEP for worker XHR)
    // - .pack: served using the pre-compressed .pack.br file with Content-Encoding: br
    //   so the browser decompresses transparently — no brotli.wasm needed
    {
      name: 'serve-emception',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!req.url?.startsWith('/emception/') && !req.url?.startsWith('/wasm/')) return next()

          const urlPath = req.url.split('?')[0]
          const filePath = join(process.cwd(), 'public', urlPath)

          // Serve .pack requests using pre-compressed .pack.br with Content-Encoding: br
          if (urlPath.endsWith('.pack') && !urlPath.endsWith('.pack.br')) {
            const brPath = filePath + '.br'
            if (existsSync(brPath)) {
              try {
                const content = readFileSync(brPath)
                res.setHeader('Content-Type', 'application/octet-stream')
                res.setHeader('Content-Encoding', 'br')
                res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
                res.end(content)
                return
              } catch { /* fall through */ }
            }
            // Fall back to uncompressed .pack if .br doesn't exist
            try {
              const content = readFileSync(filePath)
              res.setHeader('Content-Type', 'application/octet-stream')
              res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
              res.end(content)
              return
            } catch {
              return next()
            }
          }

          const mimeTypes: Record<string, string> = {
            '.mjs': 'application/javascript',
            '.js': 'application/javascript',
            '.wasm': 'application/wasm',
            '.data': 'application/octet-stream',
            '.a': 'application/octet-stream',
            '.json': 'application/json',
          }

          const ext = Object.keys(mimeTypes).find(e => urlPath.endsWith(e)) || ''
          const contentType = mimeTypes[ext] || null

          if (!contentType) return next()

          try {
            const content = readFileSync(filePath)
            res.setHeader('Content-Type', contentType)
            res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
            res.end(content)
          } catch {
            next()
          }
        })
      },
    },
  ],
  server: {
    headers: crossOriginHeaders,
  },
  preview: {
    headers: crossOriginHeaders,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
})
