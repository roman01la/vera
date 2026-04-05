/**
 * Verilator Worker
 *
 * Loads verilator_bin.wasm and runs it to transpile Verilog (.v/.sv)
 * files into C++ source files. Uses Emscripten's MEMFS to pass files
 * in and out.
 *
 * Messages IN:
 *   { type: 'verilate', files: Array<{path, content}>, topModule?: string }
 *
 * Messages OUT:
 *   { type: 'ready' }
 *   { type: 'progress', message: string }
 *   { type: 'verilated', cppFiles: Array<{path, content}>, warnings: string[] }
 *   { type: 'error', message: string, details?: string }
 */

/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope

interface VerilatorModule {
  FS: {
    mkdir(path: string): void
    writeFile(path: string, data: string | Uint8Array): void
    readFile(path: string, opts?: { encoding?: string }): string | Uint8Array
    readdir(path: string): string[]
    stat(path: string): { isDirectory(): boolean }
    unlink(path: string): void
  }
  callMain(args: string[]): void
}

// Module factory — loaded from verilator_bin.js
let createVerilatorModule: ((opts?: object) => Promise<VerilatorModule>) | null = null
let moduleReady = false

// Captured stderr/stdout from Verilator
let capturedStdout = ''
let capturedStderr = ''

async function initModule(): Promise<void> {
  if (moduleReady) return

  self.postMessage({ type: 'progress', message: 'Loading Verilator WASM...' })

  try {
    // Import the Emscripten-generated JS module
    // In Vite worker context, we load from the public directory
    const response = await fetch('/wasm/verilator_bin.js')
    if (!response.ok) {
      throw new Error(`Failed to fetch verilator_bin.js: ${response.status}`)
    }
    const jsCode = await response.text()

    // The MODULARIZE output assigns to a variable. We need to extract the factory.
    // Emscripten MODULARIZE produces: var createVerilatorModule = (() => { ... })();
    // We eval it in the worker scope.
    const fn = new Function(jsCode + '\nreturn createVerilatorModule;')
    createVerilatorModule = fn() as (opts?: object) => Promise<VerilatorModule>

    // Eagerly instantiate the module to trigger WASM download + compilation.
    // This caches the compiled WASM in V8 so the first verilate() call is fast.
    self.postMessage({ type: 'progress', message: 'Compiling Verilator WASM...' })
    await createVerilatorModule({
      noInitialRun: true,
      locateFile: (path: string) => `/wasm/${path}`,
      print: () => {},
      printErr: () => {},
    })

    moduleReady = true
    self.postMessage({ type: 'ready' })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    self.postMessage({ type: 'error', message: `Failed to load Verilator: ${msg}` })
  }
}

/**
 * Run Verilator on the given Verilog files.
 */
async function verilate(
  files: Array<{ path: string; content: string }>,
  topModule?: string,
  _mode: 'debug' | 'release' = 'debug',
): Promise<void> {
  if (!createVerilatorModule) {
    self.postMessage({ type: 'error', message: 'Verilator module not loaded' })
    return
  }

  capturedStdout = ''
  capturedStderr = ''

  self.postMessage({ type: 'progress', message: 'Initializing Verilator...' })

  // Create a fresh module instance for each run (clean filesystem state)
  const module = await createVerilatorModule({
    noInitialRun: true,
    locateFile: (path: string) => `/wasm/${path}`,
    print: (text: string) => { capturedStdout += text + '\n' },
    printErr: (text: string) => { capturedStderr += text + '\n' },
  })

  const FS = module.FS

  // Create working directories
  try { FS.mkdir('/work') } catch { /* may already exist */ }
  try { FS.mkdir('/work/obj') } catch { /* may already exist */ }

  // Write input Verilog files to MEMFS
  self.postMessage({ type: 'progress', message: 'Writing Verilog files...' })
  const inputPaths: string[] = []
  for (const file of files) {
    const fullPath = `/work/${file.path}`
    // Create subdirectories if needed
    const dir = fullPath.substring(0, fullPath.lastIndexOf('/'))
    try { FS.mkdir(dir) } catch { /* exists */ }
    FS.writeFile(fullPath, file.content)
    inputPaths.push(fullPath)
  }

  // Detect top module name from the first file if not specified
  const effectiveTop = topModule ?? detectTopModule(files)

  // Build Verilator command line arguments
  const threadCount = 0  // Threading: future use, set via function parameter
  const args: string[] = [
    '--cc',                           // Generate C++ output
    '--Mdir', '/work/obj',            // Output directory
    '-Wall',                          // Enable all warnings
    '--no-timing',                    // Disable timing (simpler output)
    // No --trace flag: we use a manual VCD writer in the harness instead of
    // VerilatedVcdC, avoiding file I/O and trace infrastructure dependencies.
    '--exe',                          // We'll provide our own main
    ...(threadCount > 0 ? ['--threads', String(threadCount)] : []),
    ...inputPaths,
  ]

  if (effectiveTop) {
    args.push('--top-module', effectiveTop)
  }

  self.postMessage({ type: 'progress', message: `Running Verilator (top: ${effectiveTop ?? 'auto'})...` })

  try {
    module.callMain(args)
  } catch (err) {
    // Verilator may call exit(0) on success which throws in Emscripten
    // with EXIT_RUNTIME=0. Check if we got actual output.
    const exitErr = err as { status?: number }
    if (exitErr.status !== undefined && exitErr.status !== 0) {
      self.postMessage({
        type: 'error',
        message: `Verilator exited with code ${exitErr.status}`,
        details: capturedStderr || capturedStdout,
      })
      return
    }
    // exit(0) is success — continue
  }

  // Read generated C++ files from /work/obj/
  self.postMessage({ type: 'progress', message: 'Reading generated C++ files...' })

  const cppFiles: Array<{ path: string; content: string }> = []
  const warnings: string[] = []

  try {
    const objFiles = FS.readdir('/work/obj')
    for (const name of objFiles) {
      if (name === '.' || name === '..') continue
      // Read .cpp, .h files (skip .mk, .d, .dat files)
      if (name.endsWith('.cpp') || name.endsWith('.h')) {
        const content = FS.readFile(`/work/obj/${name}`, { encoding: 'utf8' }) as string
        cppFiles.push({ path: name, content })
      }
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: 'Failed to read Verilator output',
      details: capturedStderr || String(err),
    })
    return
  }

  // Parse warnings from stderr
  if (capturedStderr) {
    const lines = capturedStderr.split('\n').filter(l => l.trim())
    for (const line of lines) {
      if (line.includes('%Warning') || line.includes('%Error')) {
        warnings.push(line)
      }
    }
  }

  if (cppFiles.length === 0) {
    self.postMessage({
      type: 'error',
      message: 'Verilator produced no output files',
      details: capturedStderr || capturedStdout || 'No .cpp or .h files found in output directory',
    })
    return
  }

  self.postMessage({
    type: 'verilated',
    cppFiles,
    warnings,
  })
}

/**
 * Try to detect the top module name from the Verilog source.
 * Returns the name of the first `module` declaration found.
 */
function detectTopModule(files: Array<{ path: string; content: string }>): string | undefined {
  for (const file of files) {
    const match = file.content.match(/\bmodule\s+(\w+)/)
    if (match) return match[1]
  }
  return undefined
}

// ── Message Handler ──────────────────────────────────────────────

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data

  switch (msg.type) {
    case 'verilate': {
      if (!moduleReady) {
        await initModule()
      }
      if (moduleReady) {
        await verilate(msg.files, msg.topModule, msg.mode || 'debug')
      }
      break
    }
    default:
      self.postMessage({ type: 'error', message: `Unknown message type: ${msg.type}` })
  }
}

// Auto-initialize on worker start
initModule()

export {}
