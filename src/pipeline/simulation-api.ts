/**
 * Simulation API
 *
 * Wraps communication with the simulation web worker, providing a typed
 * promise/callback interface for the main thread to control the simulation
 * and receive state updates.
 */

import SimulationWorker from '../workers/simulation.worker.ts?worker'

// ── Types ──────────────────────────────────────────────────────────

/** Signal value snapshot for a single update tick */
export interface SimSignalValue {
  index: number
  value: string
}

/** Full simulation state snapshot */
export interface SimState {
  cycleCount: number
  signals: SimSignalValue[]
}

/** Signal metadata returned after loading a simulation */
export interface SimSignalInfo {
  name: string
  width: number
  direction: 'input' | 'output' | 'internal'
}

// ── SimulationRunner ───────────────────────────────────────────────

export class SimulationRunner {
  private worker: Worker | null = null
  private pauseFlag: Int32Array | null = null  // SAB shared with worker for pause signaling
  private pendingLoad: {
    resolve: (signals: SimSignalInfo[]) => void
    reject: (err: Error) => void
  } | null = null
  private pendingVcd: {
    resolve: (data: string) => void
    reject: (err: Error) => void
  } | null = null

  /** Called on each simulation state update (signal values + cycle count) */
  onStateUpdate: ((state: SimState) => void) | null = null
  /** Called when the simulation emits $display output */
  onConsoleOutput: ((text: string) => void) | null = null
  /** Called when the simulation finishes ($finish or max cycles reached) */
  onFinished: (() => void) | null = null
  /** Called on errors */
  onError: ((message: string) => void) | null = null

  constructor() {
    this.initWorker()
  }

  private initWorker(): void {
    this.worker = new SimulationWorker()
    // Expose for profiling/benchmarking
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(self as any).__simWorker = this.worker
    this.worker.onmessage = (e: MessageEvent) => this.handleMessage(e.data)
    this.worker.onerror = (e: ErrorEvent) => {
      this.onError?.(`Worker error: ${e.message}`)
    }
  }

  private handleMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'loaded': {
        const signals = msg.signals as SimSignalInfo[]
        this.pendingLoad?.resolve(signals)
        this.pendingLoad = null
        break
      }

      case 'state': {
        const state: SimState = {
          cycleCount: msg.cycleCount as number,
          signals: msg.signals as SimSignalValue[],
        }
        this.onStateUpdate?.(state)
        break
      }

      case 'vcd-data': {
        this.pendingVcd?.resolve(msg.data as string)
        this.pendingVcd = null
        break
      }

      case 'display': {
        this.onConsoleOutput?.(msg.text as string)
        break
      }

      case 'finished': {
        this.onFinished?.()
        break
      }

      case 'pause-flag': {
        // Worker sends its SAB so we can signal pause directly via Atomics
        this.pauseFlag = new Int32Array(msg.buffer as SharedArrayBuffer)
        break
      }

      case 'error': {
        const message = msg.message as string
        // Reject any pending promises
        if (this.pendingLoad) {
          this.pendingLoad.reject(new Error(message))
          this.pendingLoad = null
        }
        if (this.pendingVcd) {
          this.pendingVcd.reject(new Error(message))
          this.pendingVcd = null
        }
        this.onError?.(message)
        break
      }
    }
  }

  /**
   * Load a compiled simulation WASM binary into the worker.
   * Returns the list of signals exposed by the simulation.
   *
   * The ArrayBuffer is transferred (not cloned) for efficiency.
   */
  async load(wasmBytes: Uint8Array, jsGlue?: string, threaded = false, threads = 0): Promise<SimSignalInfo[]> {
    if (!this.worker) {
      this.initWorker()
    }
    return new Promise<SimSignalInfo[]>((resolve, reject) => {
      this.pendingLoad = { resolve, reject }
      const buffer = wasmBytes.buffer.slice(
        wasmBytes.byteOffset,
        wasmBytes.byteOffset + wasmBytes.byteLength,
      )
      this.worker!.postMessage(
        { type: 'load', wasmBytes: buffer, jsGlue, threaded, threads },
        [buffer], // Transfer the ArrayBuffer
      )
    })
  }

  /**
   * Start free-running the simulation.
   * State updates will be emitted via onStateUpdate.
   * Optionally stop after maxCycles.
   */
  run(maxCycles?: number): void {
    this.worker?.postMessage({ type: 'run', maxCycles })
  }

  /**
   * Pause a running simulation.
   */
  pause(): void {
    // Set pause flag via Atomics — worker checks this synchronously in the run loop
    if (this.pauseFlag) {
      Atomics.store(this.pauseFlag, 0, 1)
    }
    // Also send message for when the worker is idle (not in run loop)
    this.worker?.postMessage({ type: 'pause' })
  }

  /**
   * Step the simulation forward by N clock cycles (default: 1).
   */
  step(cycles: number = 1): void {
    this.worker?.postMessage({ type: 'step', cycles })
  }

  /**
   * Reset the simulation (asserts reset for several cycles then deasserts).
   */
  reset(): void {
    this.worker?.postMessage({ type: 'reset' })
  }

  /**
   * Set an input signal value.
   */
  setSignal(index: number, value: number): void {
    this.worker?.postMessage({ type: 'set-signal', index, value })
  }

  /**
   * Enable or disable VCD tracing.
   */
  enableTrace(enabled: boolean): void {
    this.worker?.postMessage({ type: 'enable-trace', enabled })
  }

  /**
   * Retrieve accumulated VCD trace data.
   */
  async getVcdData(): Promise<string> {
    if (!this.worker) return ''
    return new Promise<string>((resolve, reject) => {
      this.pendingVcd = { resolve, reject }
      this.worker!.postMessage({ type: 'get-vcd' })
    })
  }

  /**
   * Terminate the worker and release resources.
   */
  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    this.pendingLoad = null
    this.pendingVcd = null
  }
}
