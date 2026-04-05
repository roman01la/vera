/**
 * Vue composable that bridges the Pipeline engine with the Pinia store.
 *
 * Creates a singleton Pipeline instance and syncs its state (compile status,
 * simulation status, cycle count, signals, console messages) to the store
 * so all UI components stay reactive.
 */

import { useProjectStore } from '../stores/project'
import { Pipeline } from '../pipeline/pipeline'
import type { SimState, SimSignalInfo } from '../pipeline/simulation-api'

let pipeline: Pipeline | null = null
let prewarming = false
let prewarmPromise: Promise<void> | null = null

/**
 * Returns a shared Pipeline instance wired to the Pinia store.
 * Safe to call from multiple components — only one Pipeline is created.
 */
export function usePipeline() {
  const store = useProjectStore()

  if (!pipeline) {
    pipeline = new Pipeline((state) => {
      // Suppress state updates during prewarm compilation
      if (prewarming) return
      // Map pipeline stages to store's compileStatus / simStatus
      switch (state.stage) {
        case 'verilating':
          store.compileStatus = 'verilating'
          if (state.progress) store.addConsoleMessage('info', state.progress)
          break
        case 'compiling':
        case 'loading':
          store.compileStatus = 'compiling'
          if (state.progress) store.addConsoleMessage('info', state.progress)
          break
        case 'running':
          store.compileStatus = 'ready'
          store.simStatus = 'running'
          break
        case 'paused':
          store.simStatus = 'paused'
          break
        case 'error':
          store.compileStatus = 'error'
          if (state.error) {
            store.addConsoleMessage('error', state.error)
          }
          break
        case 'idle':
          if (state.progress) {
            store.addConsoleMessage('info', state.progress)
          }
          break
      }
    })

    pipeline.setCallbacks({
      onSimStateUpdate: (state: SimState) => {
        if (prewarming) return
        store.cycleCount = state.cycleCount
        store.signals = state.signals.map((sv) => {
          const existing = store.signals[sv.index]
          return {
            name: existing?.name ?? `signal_${sv.index}`,
            width: existing?.width ?? 1,
            value: sv.value,
            direction: existing?.direction ?? 'internal',
          }
        })
      },
      onConsoleOutput: (text: string) => {
        if (prewarming) return
        store.addConsoleMessage('info', text)
      },
      onSimFinished: async () => {
        if (prewarming) return
        store.simStatus = 'stopped'
        store.addConsoleMessage('info', 'Simulation finished')
        // Auto-fetch VCD data when simulation finishes
        try {
          const data = await pipeline!.getVcdData()
          store.vcdData = data
        } catch {
          // Silently ignore — VCD may not be available
        }
      },
      onCompiled: (signals: SimSignalInfo[]) => {
        if (prewarming) return
        store.compileStatus = 'ready'
        store.signals = signals.map((s) => ({
          name: s.name,
          width: s.width,
          value: '0',
          direction: s.direction,
        }))
      },
    })

    // Eagerly preload all WASM modules and workers on startup
    pipeline.initSimulation()

    // Prewarm: initialize tools (skip compile to speed up cold start)
    store.compileStatus = 'warming'
    prewarming = true
    prewarmPromise = (async () => {
      try {
        await pipeline!.initVerilator()
        await pipeline!.initCompiler()
      } catch { /* prewarm failure is non-fatal */ }
      prewarming = false
      store.compileStatus = 'idle'
      store.addConsoleMessage('info', 'Ready')
    })()
  }

  async function compile(mode: 'debug' | 'release' = 'debug', threads: number = 0) {
    // Wait for prewarm to finish if still running
    if (prewarmPromise) {
      await prewarmPromise
      prewarmPromise = null
    }
    store.clearConsole()
    store.compileStatus = 'verilating'
    store.addConsoleMessage('info', `Starting compilation pipeline (${mode} mode)...`)

    try {
      // Compile the active file (and any other .v/.sv files it may include)
      const activeFile = store.activeFile
      if (!activeFile || (!activeFile.endsWith('.v') && !activeFile.endsWith('.sv'))) {
        store.addConsoleMessage('error', 'No Verilog file selected — open a .v file first')
        store.compileStatus = 'error'
        return
      }

      // Send all project files to Verilator (it needs them for `include/module resolution)
      // but set the active file's module as the top module
      const verilogFiles: Array<{ path: string; content: string }> = []
      for (const [name, content] of store.files) {
        if (name.endsWith('.v') || name.endsWith('.sv')) {
          verilogFiles.push({ path: name, content })
        }
      }

      // Extract top module name from the active file
      const activeContent = store.files.get(activeFile) ?? ''
      // Find all module declarations — use the LAST one as top (it's typically the wrapper)
      // Only match 'module' at start of line (not in comments)
      const allModules = [...activeContent.matchAll(/^module\s+(\w+)/gm)]
      const topModule = allModules.length > 0 ? allModules[allModules.length - 1][1] : undefined

      store.addConsoleMessage('info', `Compiling ${activeFile}${topModule ? ` (top: ${topModule})` : ''}`)

      await pipeline!.compileVerilog(verilogFiles, topModule, mode, threads)
      store.addConsoleMessage('info', 'Compilation complete — simulation ready')
      store.compileStatus = 'ready'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      store.addConsoleMessage('error', `Compilation failed: ${msg}`)
      store.compileStatus = 'error'
    }
  }

  async function run() {
    if (store.compileStatus !== 'ready') {
      await compile(store.buildMode)
      if (store.compileStatus as string !== 'ready') return
    }
    pipeline?.enableTrace(true)
    pipeline?.run()
  }

  async function pause() {
    pipeline?.pause()
    // Auto-fetch VCD data when simulation is paused
    try {
      const data = await pipeline!.getVcdData()
      store.vcdData = data
    } catch {
      // Silently ignore — VCD may not be available
    }
  }

  function step(cycles = 1) {
    if (store.compileStatus !== 'ready') return
    pipeline?.enableTrace(true)
    pipeline?.step(cycles)
  }

  function reset() {
    pipeline?.reset()
    store.cycleCount = 0
  }

  function setSignal(index: number, value: number) {
    pipeline?.setSignal(index, value)
  }

  function enableTrace(enabled: boolean) {
    pipeline?.enableTrace(enabled)
  }

  async function getVcdData(): Promise<string> {
    return pipeline?.getVcdData() ?? ''
  }

  return {
    compile,
    run,
    pause,
    step,
    reset,
    setSignal,
    enableTrace,
    getVcdData,
    pipeline,
  }
}
