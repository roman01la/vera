/**
 * C++ harness template generator for Verilator-compiled simulations.
 *
 * Generates a C++ source file that wraps the Verilator-generated model class
 * and exports C functions callable from WebAssembly. The harness is compiled
 * by Emception (emcc) to produce a .wasm module that the simulation worker
 * instantiates and drives.
 */

import type { SignalInfo } from './signal-extractor'

export interface HarnessOptions {
  /** Verilog module name, e.g. "counter" -> class Vcounter */
  moduleName: string
  /** Extracted signal metadata */
  signals: SignalInfo[]
  /** Name of the clock signal (default: "clk") */
  clockSignal?: string
  /** Name of the reset signal (default: "rst") */
  resetSignal?: string
  /** Whether reset is active-low (default: false). If true, reset is deasserted by setting to 1. */
  resetActiveLow?: boolean
  /** Enable VCD tracing support in the harness (default: true) */
  enableTracing?: boolean
  /** Number of cycles to hold reset during sim_reset() (default: 5) */
  resetCycles?: number
}

/**
 * Generate the C++ harness source code.
 */
export function generateHarness(options: HarnessOptions): string {
  const {
    moduleName,
    signals,
    clockSignal = 'clk',
    resetSignal = 'rst',
    resetActiveLow = false,
    enableTracing = true,
    resetCycles = 5,
  } = options

  const className = `V${moduleName}`
  const resetAssert = resetActiveLow ? '0' : '1'
  const resetDeassert = resetActiveLow ? '1' : '0'

  // Build signal accessor switch cases
  const getValueCases = signals
    .map(
      (sig, i) =>
        `    case ${i}: return static_cast<uint64_t>(top->${sig.name});`,
    )
    .join('\n')

  const setValueCases = signals
    .filter((sig) => sig.direction === 'input')
    .map((sig) => {
      const i = signals.indexOf(sig)
      return `    case ${i}: top->${sig.name} = static_cast<${sig.cppType}>(value); break;`
    })
    .join('\n')

  const signalInfoCases = signals
    .map((sig, i) => {
      const json = JSON.stringify({
        name: sig.name,
        width: sig.width,
        direction: sig.direction,
      })
      // Escape for C string literal
      const escaped = json.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      return `    case ${i}: info = "${escaped}"; break;`
    })
    .join('\n')

  const hasClk = signals.some((s) => s.name === clockSignal)
  const hasReset = signals.some((s) => s.name === resetSignal)

  const tracingIncludes = enableTracing
    ? `
#if VM_TRACE
#include "verilated_vcd_c.h"
#endif
`
    : ''

  const tracingGlobals = enableTracing
    ? `
#if VM_TRACE
static VerilatedVcdC* tfp = nullptr;
static bool tracing_enabled = false;
// In-memory VCD buffer for streaming to JS
static std::string vcd_buffer;
#endif
`
    : ''

  const tracingInit = enableTracing
    ? `
#if VM_TRACE
    contextp->traceEverOn(true);
#endif
`
    : ''

  const tracingEval = enableTracing
    ? `
#if VM_TRACE
    if (tracing_enabled && tfp) {
        tfp->dump(contextp->time());
    }
#endif
`
    : ''

  const tracingDestroy = enableTracing
    ? `
#if VM_TRACE
    if (tfp) {
        tfp->close();
        delete tfp;
        tfp = nullptr;
    }
#endif
`
    : ''

  const tracingFunctions = enableTracing
    ? `
SIM_EXPORT
void sim_enable_trace(bool enable) {
#if VM_TRACE
    if (enable && !tfp && top) {
        tfp = new VerilatedVcdC;
        top->trace(tfp, 99);
        tfp->open("/tmp/trace.vcd");
        tracing_enabled = true;
    } else if (!enable && tfp) {
        tfp->close();
        delete tfp;
        tfp = nullptr;
        tracing_enabled = false;
    }
    tracing_enabled = enable;
#endif
}

SIM_EXPORT
const char* sim_get_vcd_data(uint32_t* len) {
#if VM_TRACE
    if (tfp) {
        tfp->flush();
    }
    // Read VCD from the memory-backed file
    FILE* f = fopen("/tmp/trace.vcd", "rb");
    if (!f) {
        *len = 0;
        return "";
    }
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    fseek(f, 0, SEEK_SET);
    // Use the static vcd_buffer to hold the data
    vcd_buffer.resize(size);
    fread(&vcd_buffer[0], 1, size, f);
    fclose(f);
    *len = static_cast<uint32_t>(size);
    return vcd_buffer.c_str();
#else
    *len = 0;
    return "";
#endif
}
`
    : `
SIM_EXPORT
void sim_enable_trace(bool) {}

SIM_EXPORT
const char* sim_get_vcd_data(uint32_t* len) {
    *len = 0;
    return "";
}
`

  return `// Auto-generated simulation harness for ${className}
// Do not edit — regenerated on each compile.

#include <cstdint>
#include <cstring>
#include <cstdio>
#include <string>

// WASI-compatible export macro (no emscripten.h dependency)
#ifdef __wasm__
#define SIM_EXPORT __attribute__((visibility("default"))) __attribute__((used))
#else
#define SIM_EXPORT
#endif

#include <verilated.h>
#include "${className}.h"
${tracingIncludes}

static VerilatedContext* contextp = nullptr;
static ${className}* top = nullptr;
static uint64_t sim_time = 0;
static uint64_t cycle_count = 0;
static bool finished = false;
${tracingGlobals}

// Capture $display / printf output
// Emscripten's printf goes to stdout which we capture via EM_ASM
// or by overriding the stdout fd in the worker.

extern "C" {

SIM_EXPORT
void sim_init() {
    if (contextp) {
        // Already initialized — destroy and recreate
        if (top) { top->final(); delete top; }
        delete contextp;
    }
    contextp = new VerilatedContext;
${tracingInit}
    top = new ${className}{contextp, "TOP"};

    sim_time = 0;
    cycle_count = 0;
    finished = false;

    // Initialize inputs to known state
${hasClk ? `    top->${clockSignal} = 0;` : ''}
${hasReset ? `    top->${resetSignal} = ${resetDeassert};` : ''}

    top->eval();
}

SIM_EXPORT
int sim_eval() {
    if (!top || finished) return 0;
    if (contextp->gotFinish()) {
        finished = true;
        return 0;
    }

    // Advance time
    sim_time++;
    contextp->timeInc(1);

    // Toggle clock
${hasClk ? `    top->${clockSignal} = !top->${clockSignal};` : ''}

    // Count rising edges as cycles
${hasClk ? `    if (top->${clockSignal}) cycle_count++;` : '    cycle_count++;'}

    // Evaluate the model
    top->eval();
${tracingEval}

    if (contextp->gotFinish()) {
        finished = true;
        return 0;
    }
    return 1;
}

SIM_EXPORT
uint64_t sim_get_time() {
    return sim_time;
}

SIM_EXPORT
uint64_t sim_get_cycle_count() {
    return cycle_count;
}

SIM_EXPORT
uint32_t sim_get_signal_count() {
    return ${signals.length}u;
}

SIM_EXPORT
uint64_t sim_get_signal_value(uint32_t index) {
    if (!top) return 0;
    switch (index) {
${getValueCases}
    default: return 0;
    }
}

SIM_EXPORT
void sim_set_signal_value(uint32_t index, uint64_t value) {
    if (!top) return;
    switch (index) {
${setValueCases}
    default: break;
    }
}

SIM_EXPORT
uint32_t sim_get_signal_info(uint32_t index, char* buf, uint32_t buflen) {
    const char* info = "";
    switch (index) {
${signalInfoCases}
    default: break;
    }
    uint32_t len = static_cast<uint32_t>(strlen(info));
    if (len >= buflen) len = buflen - 1;
    memcpy(buf, info, len);
    buf[len] = '\\0';
    return len;
}

SIM_EXPORT
void sim_reset() {
    if (!top) return;
${hasReset ? `    top->${resetSignal} = ${resetAssert};` : '    // No reset signal found'}
    // Hold reset for ${resetCycles} full clock cycles (${resetCycles * 2} eval steps)
    for (int i = 0; i < ${resetCycles * 2}; i++) {
        sim_eval();
    }
${hasReset ? `    top->${resetSignal} = ${resetDeassert};` : ''}
    top->eval();
}

SIM_EXPORT
void sim_destroy() {
${tracingDestroy}
    if (top) {
        top->final();
        delete top;
        top = nullptr;
    }
    if (contextp) {
        delete contextp;
        contextp = nullptr;
    }
    sim_time = 0;
    cycle_count = 0;
    finished = false;
}

SIM_EXPORT
int sim_is_finished() {
    return finished ? 1 : 0;
}

${tracingFunctions}

} // extern "C"
`
}

/**
 * Detect clock signal name from a list of signals.
 * Prefers "clk", then "clock", then any signal with "clk" in the name.
 */
export function detectClockSignal(signals: SignalInfo[]): string | undefined {
  const names = signals.map((s) => s.name)
  if (names.includes('clk')) return 'clk'
  if (names.includes('clock')) return 'clock'
  if (names.includes('CLK')) return 'CLK'
  return names.find((n) => /clk|clock/i.test(n))
}

/**
 * Detect reset signal name from a list of signals.
 * Prefers "rst", "reset", "rst_n", "reset_l", etc.
 * Returns [name, isActiveLow].
 */
export function detectResetSignal(signals: SignalInfo[]): [string, boolean] | undefined {
  const names = signals.map((s) => s.name)
  // Active-high resets
  if (names.includes('rst')) return ['rst', false]
  if (names.includes('reset')) return ['reset', false]
  // Active-low resets
  if (names.includes('rst_n')) return ['rst_n', true]
  if (names.includes('rstn')) return ['rstn', true]
  if (names.includes('reset_l')) return ['reset_l', true]
  if (names.includes('reset_n')) return ['reset_n', true]
  if (names.includes('resetn')) return ['resetn', true]
  // Fallback search
  const rstSig = names.find((n) => /rst|reset/i.test(n))
  if (rstSig) {
    const isActiveLow = /_n$|_l$|^n_|^rstn$|^resetn$/i.test(rstSig)
    return [rstSig, isActiveLow]
  }
  return undefined
}
