/**
 * Pipeline Orchestrator
 *
 * Coordinates the full compilation and simulation flow:
 *   Verilog -> Verilator (transpile) -> C++ -> Emception (compile) -> WASM -> Simulation
 *
 * Each stage runs in a dedicated Web Worker to keep the UI responsive.
 */

import { VerilatorCompiler, type VerilogFile } from './verilator-api'
import { EmceptionCompiler, type CppFile, type CompilerProgress } from './emception-api'
import { SimulationRunner, type SimState, type SimSignalInfo } from './simulation-api'
import { generateWasmMain, VERILATOR_RUNTIME_FILES } from '../lib/verilator-runtime'
import { generateHarness, detectClockSignal, detectResetSignal } from '../lib/harness-template'
import { extractSignals, type SignalInfo } from '../lib/signal-extractor'

export type PipelineStage = 'idle' | 'verilating' | 'compiling' | 'loading' | 'running' | 'paused' | 'error'

export interface PipelineState {
  stage: PipelineStage
  progress?: string
  error?: string
}

export type PipelineStateCallback = (state: PipelineState) => void

export interface PipelineCallbacks {
  onStateChange?: PipelineStateCallback
  /** Simulation state update (signal values + cycle count) */
  onSimStateUpdate?: (state: SimState) => void
  /** Console output from $display */
  onConsoleOutput?: (text: string) => void
  /** Simulation finished ($finish or max cycles) */
  onSimFinished?: () => void
  /** Compilation completed, signals available */
  onCompiled?: (signals: SimSignalInfo[]) => void
}

export class Pipeline {
  private verilator: VerilatorCompiler | null = null
  private compiler: EmceptionCompiler | null = null
  private simulation: SimulationRunner | null = null
  private simulationWasm: WebAssembly.Module | null = null
  private simulationWasmBytes: Uint8Array | null = null
  private simulationJsGlue: string | undefined = undefined
  private simulationThreaded = false
  private simulationThreadCount = 0
  private signalMetadata: SignalInfo[] = []
  private callbacks: PipelineCallbacks = {}

  constructor(onStateChange?: PipelineStateCallback) {
    this.callbacks.onStateChange = onStateChange ?? undefined
  }

  /**
   * Set all pipeline callbacks.
   */
  setCallbacks(callbacks: PipelineCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
    // Re-wire simulation callbacks if runner exists
    this.wireSimulationCallbacks()
  }

  private setState(stage: PipelineStage, progress?: string, error?: string): void {
    this.callbacks.onStateChange?.({ stage, progress, error })
  }

  private wireSimulationCallbacks(): void {
    if (!this.simulation) return
    this.simulation.onStateUpdate = (state) => {
      this.callbacks.onSimStateUpdate?.(state)
    }
    this.simulation.onConsoleOutput = (text) => {
      this.callbacks.onConsoleOutput?.(text)
    }
    this.simulation.onFinished = () => {
      this.setState('idle', 'Simulation finished')
      this.callbacks.onSimFinished?.()
    }
    this.simulation.onError = (message) => {
      this.setState('error', undefined, `Simulation error: ${message}`)
    }
  }

  /**
   * Initialize the compiler worker.
   * Call this once at startup to preload Emception WASM modules.
   */
  async initCompiler(): Promise<void> {
    this.setState('idle', 'Initializing compiler...')
    this.compiler = new EmceptionCompiler()
    await this.compiler.init((p) => {
      this.setState('idle', p.message)
    })
    this.setState('idle', 'Compiler ready')
  }

  /**
   * Initialize the simulation worker.
   * Called automatically when loading a simulation, but can be called
   * early to pre-create the worker.
   */
  initSimulation(): void {
    if (this.simulation) return
    this.simulation = new SimulationRunner()
    this.wireSimulationCallbacks()
  }

  /**
   * Full compilation pipeline: Verilog source -> WASM binary.
   *
   * For now, this accepts pre-transpiled C++ files (Verilator output).
   * When the Verilator worker is implemented, this will first run
   * Verilator to produce C++ from Verilog.
   *
   * @param cppFiles — C++ files from Verilator output
   * @param modelClass — Top module class name (e.g., "Vtop")
   * @returns The compiled WebAssembly.Module
   */
  async compile(
    cppFiles: CppFile[],
    modelClass = 'Vtop',
    mode: 'debug' | 'release' = 'debug',
    threads: number = 0,
  ): Promise<WebAssembly.Module> {
    if (!this.compiler) {
      await this.initCompiler()
    }

    this.setState('compiling', 'Preparing source files...')

    // Extract signals from the generated header (if present)
    const moduleName = modelClass.startsWith('V') ? modelClass.slice(1) : modelClass
    const headerFile = cppFiles.find(f => f.path === `${modelClass}.h` || f.path === `${modelClass}___024root.h`)
    if (headerFile) {
      this.signalMetadata = extractSignals(headerFile.content, moduleName)
    }

    // Generate the WASM main harness that wraps the Verilator model
    const modelHeader = `${modelClass}.h`
    let mainCpp: string

    if (this.signalMetadata.length > 0) {
      // Use the full harness template with signal introspection
      const clockSignal = detectClockSignal(this.signalMetadata)
      const resetInfo = detectResetSignal(this.signalMetadata)
      mainCpp = generateHarness({
        moduleName,
        signals: this.signalMetadata,
        clockSignal: clockSignal ?? 'clk',
        resetSignal: resetInfo?.[0] ?? 'rst',
        resetActiveLow: resetInfo?.[1] ?? false,
        enableTracing: true,
        threads,
      })
    } else {
      // Fall back to the simple harness
      mainCpp = generateWasmMain(modelClass, modelHeader)
    }

    // Assemble all files for compilation:
    // 1. Verilator-generated C++ files (from transpilation)
    // 2. The WASM harness main.cpp
    // 3. Verilator runtime files are written by the worker on init
    const allFiles: CppFile[] = [
      ...cppFiles,
      { path: 'sim_main.cpp', content: mainCpp },
    ]

    this.setState('compiling', 'Compiling C++ to WASM...')

    const onProgress: (p: CompilerProgress) => void = (p) => {
      this.setState('compiling', p.message)
    }

    try {
      const result = await this.compiler!.compile(allFiles, undefined, onProgress, mode, threads)
      this.simulationWasmBytes = result.wasmBytes
      this.simulationJsGlue = result.jsGlue
      this.simulationThreaded = result.threaded ?? false
      this.simulationThreadCount = threads
      this.simulationWasm = await WebAssembly.compile(result.wasmBytes.slice().buffer)
      this.setState('idle', 'Compilation complete')
      return this.simulationWasm
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.setState('error', undefined, `Compilation failed: ${msg}`)
      throw err
    }
  }

  /**
   * Initialize the Verilator worker.
   * Call once at startup to preload the Verilator WASM module.
   */
  async initVerilator(): Promise<void> {
    this.setState('idle', 'Initializing Verilator...')
    this.verilator = new VerilatorCompiler()
    await this.verilator.init((msg) => {
      this.setState('idle', msg)
    })
    this.setState('idle', 'Verilator ready')
  }

  /**
   * Full pipeline: Verilog source files → running simulation.
   *
   * 1. Verilator transpiles .v → C++
   * 2. Emception compiles C++ → WASM
   * 3. Simulation worker loads and runs the WASM
   */
  async compileVerilog(
    files: VerilogFile[],
    topModule?: string,
    mode: 'debug' | 'release' = 'debug',
    threads: number = 0,
  ): Promise<SimSignalInfo[]> {
    // Step 1: Verilate
    this.setState('verilating', 'Transpiling Verilog to C++...')

    if (!this.verilator) {
      await this.initVerilator()
    }

    let cppFiles: CppFile[]
    try {
      const result = await this.verilator!.verilate(files, topModule, (msg) => {
        this.setState('verilating', msg)
      }, mode, threads)
      cppFiles = result.cppFiles

      // Log warnings
      for (const warn of result.warnings) {
        this.callbacks.onConsoleOutput?.(`[Verilator] ${warn}`)
      }

      this.callbacks.onConsoleOutput?.(
        `Verilator produced ${cppFiles.length} C++ files`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.setState('error', undefined, `Verilator failed: ${msg}`)
      throw err
    }

    // Step 2: Detect top module class name from generated files
    const headerFile = cppFiles.find(f => f.path.match(/^V\w+\.h$/) && !f.path.includes('__'))
    const modelClass = headerFile
      ? headerFile.path.replace('.h', '')
      : 'Vtop'

    // Step 3: Compile C++ → WASM
    await this.compile(cppFiles, modelClass, mode, threads)

    // Step 4: Load into simulation worker
    return this.loadSimulation(this.simulationWasmBytes ?? undefined, this.simulationJsGlue, this.simulationThreaded)
  }

  /**
   * Load a compiled simulation WASM module into the simulation worker.
   *
   * @param wasmBytes — Raw WASM bytes. If not provided, will serialize
   *   from the last compiled WebAssembly.Module (not yet supported; pass bytes directly).
   */
  async loadSimulation(wasmBytes?: Uint8Array, jsGlue?: string, threaded = false): Promise<SimSignalInfo[]> {
    if (!wasmBytes && !this.simulationWasmBytes) {
      throw new Error('No compiled simulation available — call compile() first or provide wasmBytes')
    }

    this.setState('loading', 'Loading simulation into worker...')
    this.initSimulation()

    const bytes = wasmBytes ?? this.simulationWasmBytes!
    const glue = jsGlue ?? this.simulationJsGlue
    try {
      const signals = await this.simulation!.load(bytes, glue, threaded, threaded ? this.simulationThreadCount : 0)
      this.setState('idle', 'Simulation loaded and ready')
      this.callbacks.onCompiled?.(signals)
      return signals
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.setState('error', undefined, `Failed to load simulation: ${msg}`)
      throw err
    }
  }

  /**
   * Compile and then immediately load the simulation.
   * Convenience method that chains compile() + loadSimulation().
   */
  async compileAndLoad(
    cppFiles: CppFile[],
    modelClass = 'Vtop',
    mode: 'debug' | 'release' = 'debug',
  ): Promise<SimSignalInfo[]> {
    await this.compile(cppFiles, modelClass, mode)
    return this.loadSimulation(this.simulationWasmBytes ?? undefined, this.simulationJsGlue, this.simulationThreaded)
  }

  // ── Simulation controls ────────────────────────────────────────

  /** Start free-running the simulation */
  run(maxCycles?: number): void {
    if (!this.simulation) {
      this.setState('error', undefined, 'No simulation loaded')
      return
    }
    this.setState('running', 'Simulation running')
    this.simulation.run(maxCycles)
  }

  /** Pause a running simulation */
  pause(): void {
    if (!this.simulation) return
    this.setState('paused', 'Simulation paused')
    this.simulation.pause()
  }

  /** Step forward N clock cycles (default: 1) */
  step(cycles: number = 1): void {
    if (!this.simulation) {
      this.setState('error', undefined, 'No simulation loaded')
      return
    }
    this.simulation.step(cycles)
  }

  /** Reset the simulation */
  reset(): void {
    if (!this.simulation) return
    this.setState('idle', 'Simulation reset')
    this.simulation.reset()
  }

  /** Set an input signal value by index */
  setSignal(index: number, value: number): void {
    this.simulation?.setSignal(index, value)
  }

  /** Enable/disable VCD tracing */
  enableTrace(enabled: boolean): void {
    this.simulation?.enableTrace(enabled)
  }

  /** Get accumulated VCD data */
  async getVcdData(): Promise<string> {
    if (!this.simulation) return ''
    return this.simulation.getVcdData()
  }

  /** Get current signal metadata extracted during compilation */
  getSignalMetadata(): SignalInfo[] {
    return this.signalMetadata
  }

  /**
   * Get the Verilator runtime files as CppFile[] for inspection/debugging.
   */
  getVerilatorRuntime(): CppFile[] {
    return VERILATOR_RUNTIME_FILES.map(f => ({
      path: f.path.replace('/verilator/include/', ''),
      content: f.content,
    }))
  }

  dispose(): void {
    this.verilator?.dispose()
    this.verilator = null
    this.compiler?.dispose()
    this.compiler = null
    this.simulation?.dispose()
    this.simulation = null
    this.simulationWasm = null
    this.simulationWasmBytes = null
    this.signalMetadata = []
    this.callbacks = {}
  }
}
