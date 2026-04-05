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
    threads = 0,
  } = options

  const className = `V${moduleName}`
  const resetAssert = resetActiveLow ? '0' : '1'
  const resetDeassert = resetActiveLow ? '1' : '0'

  // Build signal accessor switch cases
  const getValueCases = signals
    .map(
      (sig, i) =>
        sig.width > 64
          ? `    case ${i}: return 0; // ${sig.name} is ${sig.width}-bit wide, too large for uint64_t`
          : `    case ${i}: return static_cast<uint64_t>(top->${sig.name});`,
    )
    .join('\n')

  const setValueCases = signals
    .filter((sig) => sig.direction === 'input' && sig.width <= 64)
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

  const tracingIncludes = ''  // No verilated_vcd_c.h needed — manual VCD writer

  // Manual VCD writer — stores signal changes in a string buffer, no file I/O.
  // Uses safe VCD identifiers (a-z, A-Z) to avoid C++ string escaping issues.
  function vcdId(index: number): string {
    // Use a-z (97-122), A-Z (65-90) — safe in C++ strings
    if (index < 26) return String.fromCharCode(97 + index)  // a-z
    if (index < 52) return String.fromCharCode(65 + index - 26)  // A-Z
    return String.fromCharCode(48 + index - 52)  // 0-9 fallback
  }

  const tracingGlobals = enableTracing
    ? `
static bool tracing_enabled = false;
static bool vcd_header_written = false;
${signals.filter((sig) => sig.width <= 64).map((sig) => `static uint64_t prev_${sig.name} = ~0ULL;`).join('\n')}

// Pre-allocated VCD ring buffer — no std::string, no reallocation
#define VCD_BUF_SIZE (256 * 1024 * 1024)  // 256MB fixed buffer
static char* vcd_buf = nullptr;
static uint32_t vcd_pos = 0;
static uint32_t vcd_capacity = 0;

static void vcd_ensure_buf() {
    if (!vcd_buf) {
        vcd_buf = (char*)malloc(VCD_BUF_SIZE);
        vcd_capacity = vcd_buf ? VCD_BUF_SIZE : 0;
        vcd_pos = 0;
    }
}

static inline void vcd_putc(char c) {
    if (vcd_pos < vcd_capacity) vcd_buf[vcd_pos++] = c;
}

static inline void vcd_puts(const char* s) {
    while (*s && vcd_pos < vcd_capacity) vcd_buf[vcd_pos++] = *s++;
}

static void vcd_putu(uint64_t v) {
    char tmp[24];
    int len = 0;
    if (v == 0) { vcd_putc('0'); return; }
    while (v > 0) { tmp[len++] = '0' + (v % 10); v /= 10; }
    for (int i = len - 1; i >= 0; i--) vcd_putc(tmp[i]);
}

static void vcd_write_header() {
    vcd_ensure_buf();
    vcd_pos = 0;
    vcd_puts("$timescale 1ns $end\\n");
    vcd_puts("$scope module top $end\\n");
${signals.map((sig, i) => {
  const id = vcdId(i)
  return `    vcd_puts("$var wire ${sig.width} ${id} ${sig.name} $end\\n");`
}).join('\n')}
    vcd_puts("$upscope $end\\n");
    vcd_puts("$enddefinitions $end\\n");
    vcd_header_written = true;
}

static void vcd_dump_signals() {
    if (!top || vcd_pos >= vcd_capacity - 256) return;  // Leave margin
    vcd_putc('#');
    vcd_putu(sim_time);
    vcd_putc('\\n');
${signals.filter((sig) => sig.width <= 64).map((sig, i) => {
  const id = vcdId(i)
  if (sig.width === 1) {
    return `    { uint64_t v = top->${sig.name}; if (v != prev_${sig.name}) { vcd_putc(v ? '1' : '0'); vcd_putc('${id}'); vcd_putc('\\n'); prev_${sig.name} = v; } }`
  } else {
    return `    { uint64_t v = top->${sig.name}; if (v != prev_${sig.name}) { vcd_putc('b'); for (int b = ${sig.width - 1}; b >= 0; b--) vcd_putc(((v >> b) & 1) ? '1' : '0'); vcd_putc(' '); vcd_putc('${id}'); vcd_putc('\\n'); prev_${sig.name} = v; } }`
  }
}).join('\n')}
}
`
    : ''

  const tracingInit = ''
  const tracingEval = enableTracing
    ? `
    if (tracing_enabled) {
        if (!vcd_header_written) vcd_write_header();
        vcd_dump_signals();
    }
`
    : ''

  const tracingDestroy = ''

  const tracingFunctions = `
SIM_EXPORT
void sim_enable_trace(bool enable) {
    tracing_enabled = enable;
    if (enable) {
        vcd_header_written = false;
${signals.filter((sig) => sig.width <= 64).map((sig) => `        prev_${sig.name} = ~0ULL;`).join('\n')}
    }
}

SIM_EXPORT
uint32_t sim_get_vcd_data(uint32_t* len) {
    if (!vcd_buf || vcd_pos == 0) { *len = 0; return 0; }
    *len = vcd_pos;
    return reinterpret_cast<uint32_t>(vcd_buf);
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
${threads > 0 ? `    contextp->threads(${threads});\n` : ''}${tracingInit}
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
uint32_t sim_get_time() {
    return static_cast<uint32_t>(sim_time);
}

SIM_EXPORT
uint32_t sim_get_cycle_count() {
    return static_cast<uint32_t>(cycle_count);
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

SIM_EXPORT
uint32_t sim_run_cycles(uint32_t n) {
    // Run n full clock cycles entirely in WASM — minimal overhead.
    if (!top || finished) return 0;
${hasClk ? `
    // Tight loop: rising edge eval only.
    // For posedge-only designs (the common case), the falling edge eval
    // produces no state changes. We still toggle clk so the waveform is correct,
    // but we only eval on the rising edge where actual work happens.
    for (uint32_t i = 0; i < n; i++) {
        top->${clockSignal} = 1;
        top->eval();
        top->${clockSignal} = 0;
    }
` : `
    for (uint32_t i = 0; i < n; i++) {
        top->eval();
    }
`}
    sim_time += n * 2;
    cycle_count += n;
    contextp->timeInc(n * 2);
    if (contextp->gotFinish()) finished = true;
    return n;
}

// Bare eval benchmark — just calls top->eval() N times with minimal overhead
SIM_EXPORT
uint32_t sim_bench_eval(uint32_t n) {
    if (!top) return 0;
    for (uint32_t i = 0; i < n; i++) {
        top->eval();
    }
    return n;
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
