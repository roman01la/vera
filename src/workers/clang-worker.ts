/**
 * Clang Sub-Worker
 *
 * A lightweight worker that loads a single llvm-box instance and compiles
 * one .cpp file at a time. Multiple instances of this worker run in parallel
 * to speed up compilation.
 *
 * Messages IN:
 *   { type: 'init', origin: string }  — load llvm-box and filesystem
 *   { type: 'compile', id: string, cppPath: string, objPath: string, flags: string[], fileContents: Record<string, string|Uint8Array> }
 *
 * Messages OUT:
 *   { type: 'ready' }
 *   { type: 'compiled', id: string }
 *   { type: 'error', id: string, message: string, details?: string }
 */

/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope

// Static imports — bundled into the worker by Vite
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import FileSystemModule from '../emception/FileSystem.mjs'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import LlvmBoxModule from '../emception/LlvmBoxProcess.mjs'
import verilatorHeaders from '../wasm-bundle/verilator-headers.json'
import { loadSysrootLibs } from '../lib/sysroot-libs'
import { assetUrl } from '../lib/asset-urls'
import { installAssetFetchOverride } from '../lib/asset-fetch'

installAssetFetchOverride()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let emFS: any = null
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let clangTool: any = null
let ready = false

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data

  switch (msg.type) {
    case 'init': {
      try {
        const origin = msg.origin as string

        // Pre-fetch wasm-package.wasm (needed by FileSystem) — locateFile doesn't work in bundled mode
        const wpResp = await fetch(`${origin}${assetUrl('/emception/wasm-package/wasm-package.wasm')}`)
        const wpBin = wpResp.ok ? new Uint8Array(await wpResp.arrayBuffer()) : undefined

        // Create filesystem
        emFS = await new FileSystemModule(wpBin ? { wasmBinary: wpBin } : {})

        // Set up lazy packs
        const packUrls: Record<string, string> = {
          emscripten: `${origin}${assetUrl('/emception/packages/emscripten.pack')}`,
          wasm: `${origin}${assetUrl('/emception/packages/wasm.pack')}`,
        }
        emFS.mkdirTree('/lazy')
        for (const [name, url] of Object.entries(packUrls)) {
          emFS.cachedLazyFolder(`/lazy/${name}`, url, 0o777, `/lazy/${name}`)
        }
        emFS.symlink('/lazy/emscripten', '/emscripten')
        emFS.symlink('/lazy/wasm', '/wasm')

        // Preload packs
        await emFS.preloadLazy('/lazy/wasm')       // has default llvm-box.wasm
        await emFS.preloadLazy('/lazy/emscripten')  // has sysroot headers + libs

        // Load Verilator headers (bundled JSON)
        const headers = verilatorHeaders as Record<string, string>
        emFS.mkdirTree('/verilator/include')
        for (const [name, content] of Object.entries(headers)) {
          if (name.includes('/')) {
            try { emFS.mkdirTree('/verilator/include/' + name.substring(0, name.lastIndexOf('/'))) } catch { /* exists */ }
          }
          emFS.writeFile(`/verilator/include/${name}`, content)
        }
        emFS.writeFile('/verilator/include/verilated_config.h', [
          '#ifndef VERILATED_CONFIG_H_',
          '#define VERILATED_CONFIG_H_',
          '#define VERILATOR_PRODUCT "Verilator"',
          '#define VERILATOR_VERSION "5.046"',
          '#define VERILATOR_VERSION_INTEGER 5046000',
          '#define VL_THREADED 0',
          '#define VL_DEBUG 0',
          '#define VL_COVERAGE 0',
          '#endif',
        ].join('\n'))

        // Load optimized sysroot libs from concatenated bundle
        try { emFS.mkdirTree('/opt/sysroot-lib') } catch { /* exists */ }
        try {
          const sliced = await loadSysrootLibs(origin)
          for (const [name, data] of Object.entries(sliced)) {
            emFS.writeFile(`/opt/sysroot-lib/${name}`, data)
          }
        } catch { /* non-fatal */ }

        // Pre-fetch LLVM 19 WASM binary (matches the emsdk 5.0.5 .mjs glue)
        let wasmBinary: Uint8Array | undefined
        try {
          const resp = await fetch(`${origin}${assetUrl('/wasm/llvm-box.wasm')}`)
          if (resp.ok) wasmBinary = new Uint8Array(await resp.arrayBuffer())
        } catch { /* fall back to pack version */ }

        // Create llvm-box instance
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        clangTool = await new LlvmBoxModule({
          FS: emFS.FS,
          onrunprocess: () => ({ returncode: 1, stdout: '', stderr: 'Not supported' }),
          ...(wasmBinary ? { wasmBinary } : {}),
        })

        // Write tool stubs
        emFS.mkdirTree('/usr/bin')
        for (const tool of ['/usr/bin/clang', '/usr/bin/clang++', '/usr/bin/wasm-ld', '/usr/bin/lld']) {
          emFS.writeFile(tool, '')
        }

        ready = true
        self.postMessage({ type: 'ready' })
      } catch (err) {
        self.postMessage({ type: 'error', id: 'init', message: String(err) })
      }
      break
    }

    case 'compile': {
      if (!ready || !clangTool || !emFS) {
        self.postMessage({ type: 'error', id: msg.id, message: 'Not initialized' })
        break
      }

      try {
        // Write source files to this worker's filesystem
        const fileContents = msg.fileContents as Record<string, string | Uint8Array>
        for (const [path, content] of Object.entries(fileContents)) {
          const dir = path.substring(0, path.lastIndexOf('/'))
          try { emFS.mkdirTree(dir) } catch { /* exists */ }
          emFS.writeFile(path, content)
        }

        // Compile
        const result = clangTool.exec(
          ['/usr/bin/clang++', ...msg.flags, '-c', msg.cppPath, '-o', msg.objPath],
          { cwd: '/working' },
        )

        if (result.returncode !== 0) {
          self.postMessage({
            type: 'error',
            id: msg.id,
            message: `Compilation failed for ${msg.cppPath}`,
            details: result.stderr || result.stdout,
          })
        } else {
          // Read the .o file and send it back
          const objData = emFS.readFile(msg.objPath) as Uint8Array
          const buffer = objData.buffer.slice(objData.byteOffset, objData.byteOffset + objData.byteLength)
          self.postMessage(
            { type: 'compiled', id: msg.id, objData: buffer },
            [buffer],
          )
        }
      } catch (err) {
        self.postMessage({ type: 'error', id: msg.id, message: String(err) })
      }
      break
    }
  }
}

export {}
