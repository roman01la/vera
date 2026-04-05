/**
 * Emception API
 *
 * Typed wrapper around the compiler Web Worker that provides a clean
 * async interface for compiling C++ source files to WASM in the browser.
 *
 * Usage:
 *   const compiler = new EmceptionCompiler()
 *   await compiler.init()
 *   const wasmBytes = await compiler.compile([
 *     { path: 'Vtop.cpp', content: '...' },
 *     { path: 'Vtop__Syms.cpp', content: '...' },
 *   ])
 *   const module = await WebAssembly.instantiate(wasmBytes)
 */

export interface CppFile {
  /** Filename, e.g. "Vtop.cpp" — will be placed in /working/ */
  path: string
  /** C++ source content */
  content: string
}

export type CompilerStage = 'init' | 'compile' | 'link' | 'optimize'

export interface CompilerProgress {
  stage: string
  message: string
}

/** Messages sent TO the compiler worker */
export interface CompileRequest {
  type: 'compile'
  files: CppFile[]
  flags?: string[]
  mode?: 'debug' | 'release'
}

/** Messages received FROM the compiler worker */
export type CompilerResponse =
  | { type: 'ready' }
  | { type: 'progress'; stage: string; message: string }
  | { type: 'compiled'; wasmBytes: ArrayBuffer; jsGlue?: string; threaded?: boolean }
  | { type: 'error'; message: string; details?: string }

export interface CompileResult {
  wasmBytes: Uint8Array
  jsGlue?: string
  threaded?: boolean
}

/** Callback for progress updates during compilation */
export type ProgressCallback = (progress: CompilerProgress) => void

export class EmceptionCompiler {
  private worker: Worker | null = null
  private ready = false
  private readyPromise: Promise<void> | null = null
  private onProgress: ProgressCallback | null = null

  /**
   * Initialize the compiler by spawning the worker and waiting for it
   * to load Emception's WASM modules.
   *
   * @param onProgress — Optional callback for progress updates during init
   */
  async init(onProgress?: ProgressCallback): Promise<void> {
    if (this.ready) return
    if (this.readyPromise) return this.readyPromise

    this.onProgress = onProgress ?? null

    this.readyPromise = new Promise<void>((resolve, reject) => {
      try {
        // Create the worker using Vite's worker import pattern
        this.worker = new Worker(
          new URL('../workers/compiler.worker.ts', import.meta.url),
          { type: 'module' }
        )
      } catch (err) {
        reject(new Error(`Failed to create compiler worker: ${err}`))
        return
      }

      const onMessage = (e: MessageEvent<CompilerResponse>) => {
        const msg = e.data
        switch (msg.type) {
          case 'ready':
            this.ready = true
            this.onProgress = null  // Clear init-time callback to avoid double-firing during compile
            resolve()
            break
          case 'progress':
            this.onProgress?.({ stage: msg.stage, message: msg.message })
            break
          case 'error':
            if (!this.ready) {
              reject(new Error(`Compiler init failed: ${msg.message}`))
            }
            break
        }
      }

      const onError = (e: ErrorEvent) => {
        if (!this.ready) {
          reject(new Error(`Compiler worker error: ${e.message || e.filename || 'unknown error (check browser devtools)'}`))
        }
      }

      this.worker.addEventListener('message', onMessage)
      this.worker.addEventListener('error', onError)
    })

    return this.readyPromise
  }

  /**
   * Compile C++ source files to a WASM binary.
   *
   * @param files — Array of C++ source files (filename + content)
   * @param flags — Optional extra clang flags
   * @param onProgress — Optional callback for per-compilation progress
   * @returns The compiled WASM binary as a Uint8Array
   */
  async compile(
    files: CppFile[],
    flags?: string[],
    onProgress?: ProgressCallback,
    mode: 'debug' | 'release' = 'debug',
    threads: number = 0,
  ): Promise<CompileResult> {
    if (!this.worker) {
      throw new Error('Compiler not initialized — call init() first')
    }
    if (!this.ready) {
      await this.readyPromise
    }

    return new Promise<CompileResult>((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('Worker terminated'))
        return
      }

      const handler = (e: MessageEvent<CompilerResponse>) => {
        const msg = e.data
        switch (msg.type) {
          case 'compiled':
            this.worker?.removeEventListener('message', handler)
            console.log('[emception-api] compiled msg.threaded =', msg.threaded, 'keys:', Object.keys(msg))
            resolve({
              wasmBytes: new Uint8Array(msg.wasmBytes),
              jsGlue: msg.jsGlue,
              threaded: (msg as any).threaded,
            })
            break
          case 'error':
            this.worker?.removeEventListener('message', handler)
            reject(new CompilationError(msg.message, msg.details))
            break
          case 'progress':
            onProgress?.({ stage: msg.stage, message: msg.message })
            break
        }
      }

      this.worker.addEventListener('message', handler)

      const request: CompileRequest = {
        type: 'compile',
        files,
        flags,
        mode,
        threads,
      }
      this.worker.postMessage(request)
    })
  }

  /**
   * Compile C++ files and return a WebAssembly.Module ready for instantiation.
   * This is a convenience wrapper around compile().
   */
  async compileToModule(
    files: CppFile[],
    flags?: string[],
    onProgress?: ProgressCallback
  ): Promise<WebAssembly.Module> {
    const result = await this.compile(files, flags, onProgress)
    return WebAssembly.compile(result.wasmBytes.slice().buffer)
  }

  /**
   * Terminate the compiler worker and release resources.
   */
  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.ready = false
    this.readyPromise = null
    this.onProgress = null
  }
}

/**
 * Error thrown when C++ compilation fails.
 */
export class CompilationError extends Error {
  /** Detailed error output (compiler stderr) */
  details?: string

  constructor(message: string, details?: string) {
    super(message)
    this.name = 'CompilationError'
    this.details = details
  }
}
