/**
 * Verilator API
 *
 * Typed wrapper around the Verilator web worker. Sends Verilog source files
 * to the worker and receives transpiled C++ output.
 */

import type { CppFile } from './emception-api'

export interface VerilogFile {
  /** Filename, e.g. "counter.v" */
  path: string
  /** Verilog source content */
  content: string
}

export interface VerilateResult {
  /** Generated C++ files (Vtop.cpp, Vtop.h, etc.) */
  cppFiles: CppFile[]
  /** Verilator warnings */
  warnings: string[]
}

export type VerilatorProgress = (message: string) => void

export class VerilatorCompiler {
  private worker: Worker | null = null
  private ready = false
  private readyPromise: Promise<void> | null = null

  /**
   * Initialize by spawning the worker and waiting for Verilator WASM to load.
   */
  async init(onProgress?: VerilatorProgress): Promise<void> {
    if (this.ready) return
    if (this.readyPromise) return this.readyPromise

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.worker = new Worker(
        new URL('../workers/verilator.worker.ts', import.meta.url),
        { type: 'module' },
      )

      const handler = (e: MessageEvent) => {
        const msg = e.data
        switch (msg.type) {
          case 'ready':
            this.ready = true
            this.worker?.removeEventListener('message', handler)
            resolve()
            break
          case 'progress':
            onProgress?.(msg.message)
            break
          case 'error':
            if (!this.ready) {
              this.worker?.removeEventListener('message', handler)
              reject(new Error(msg.message))
            }
            break
        }
      }

      this.worker.addEventListener('message', handler)
      this.worker.addEventListener('error', (e) => {
        if (!this.ready) reject(new Error(`Worker error: ${e.message}`))
      })
    })

    return this.readyPromise
  }

  /**
   * Transpile Verilog source files to C++.
   *
   * @param files — Verilog source files
   * @param topModule — Top module name (auto-detected if omitted)
   * @param onProgress — Progress callback
   * @returns Generated C++ files and any warnings
   */
  async verilate(
    files: VerilogFile[],
    topModule?: string,
    onProgress?: VerilatorProgress,
    mode: 'debug' | 'release' = 'debug',
    threads: number = 0,
  ): Promise<VerilateResult> {
    if (!this.worker) throw new Error('Verilator not initialized — call init() first')
    if (!this.ready) await this.readyPromise

    return new Promise<VerilateResult>((resolve, reject) => {
      const handler = (e: MessageEvent) => {
        const msg = e.data
        switch (msg.type) {
          case 'verilated':
            this.worker?.removeEventListener('message', handler)
            resolve({
              cppFiles: msg.cppFiles as CppFile[],
              warnings: msg.warnings as string[],
            })
            break
          case 'error':
            this.worker?.removeEventListener('message', handler)
            reject(new VerilatorError(msg.message, msg.details))
            break
          case 'progress':
            onProgress?.(msg.message)
            break
        }
      }

      this.worker!.addEventListener('message', handler)
      this.worker!.postMessage({
        type: 'verilate',
        files,
        topModule,
        mode,
        threads,
      })
    })
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.ready = false
    this.readyPromise = null
  }
}

export class VerilatorError extends Error {
  details?: string

  constructor(message: string, details?: string) {
    super(message)
    this.name = 'VerilatorError'
    this.details = details
  }
}
