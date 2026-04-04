/**
 * Signal extractor for Verilator-generated header files.
 *
 * Parses the generated V<module>.h or V<module>___024root.h to extract
 * signal metadata (name, width, direction, C++ type).
 *
 * Verilator 5.x generates signal declarations using VL_IN8/VL_OUT8/VL_SIG8
 * macros (defined in verilated_types.h) which expand to CData/SData/IData/QData
 * type declarations. The header may also contain direct typed member declarations.
 */

export interface SignalInfo {
  /** Signal name as it appears in Verilog, e.g. "clk", "count" */
  name: string
  /** Bit width of the signal */
  width: number
  /** Direction: input, output, or internal */
  direction: 'input' | 'output' | 'internal'
  /** C++ type used by Verilator: CData (1-8 bit), SData (9-16), IData (17-32), QData (33-64), VlWide<N> (65+) */
  cppType: string
  /** C++ member access expression, e.g. "top->clk" */
  cppMember: string
}

/**
 * Macro-based signal declaration patterns.
 *
 * Verilator emits declarations like:
 *   VL_IN8(&clk, 0, 0);       — input, 1-bit (CData)
 *   VL_OUT8(&count, 7, 0);    — output, 8-bit (CData)
 *   VL_IN16(&data, 15, 0);    — input, 16-bit (SData)
 *   VL_OUT(&result, 31, 0);   — output, 32-bit (IData)
 *   VL_SIG64(&wide, 63, 0);   — internal, 64-bit (QData)
 *   VL_SIGW(&bus, 127, 0, 4); — internal, 128-bit (VlWide<4>)
 *
 * In modern Verilator 5.x the macros are simple typedefs, and the header
 * often uses direct member declarations instead. We handle both patterns.
 */

// Regex for VL_IN*/VL_OUT*/VL_SIG*/VL_INOUT* macro invocations
// Format: VL_IN8(name, msb, lsb) or VL_IN8(&name, msb, lsb)
const MACRO_RE =
  /\bVL_(IN|OUT|INOUT|SIG)(8|16|64|W)?\s*\(\s*&?\s*(\w+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*(\d+))?\s*\)/g

// Regex for direct typed member declarations in the model class
// Format: CData/*0:0*/ clk;  or  IData/*31:0*/ count;
const MEMBER_RE =
  /\b(CData|SData|IData|QData)\s*(?:\/\*\s*(\d+):(\d+)\s*\*\/)?\s+(\w+)\s*;/g

// Regex for VlWide<N> member declarations
const WIDE_MEMBER_RE =
  /\bVlWide<(\d+)>\s*(?:\/\*\s*(\d+):(\d+)\s*\*\/)?\s+(\w+)\s*;/g

const MACRO_MAP: Record<string, 'input' | 'output' | 'internal'> = {
  IN: 'input',
  OUT: 'output',
  INOUT: 'input',
  SIG: 'internal',
}

function cppTypeForWidth(width: number): string {
  if (width <= 8) return 'CData'
  if (width <= 16) return 'SData'
  if (width <= 32) return 'IData'
  if (width <= 64) return 'QData'
  const words = Math.ceil(width / 32)
  return `VlWide<${words}>`
}

/** Names to exclude — these are Verilator internal signals, not user signals */
const INTERNAL_EXCLUDE = new Set([
  '__VactContinue',
  '__VstlFirstIteration',
  '__VicoFirstIteration',
  '__VactIterCount',
  '__VactDidInit',
])

/**
 * Extract signal metadata from a Verilator-generated header file.
 *
 * @param headerContent - The contents of the generated V<module>.h or
 *   V<module>___024root.h header file.
 * @param moduleName - The Verilog module name (e.g. "counter"). The
 *   generated class will be V<moduleName>.
 * @returns Array of SignalInfo describing each signal.
 */
export function extractSignals(headerContent: string, _moduleName: string): SignalInfo[] {
  const signals = new Map<string, SignalInfo>()

  // Strategy 1: Parse VL_IN*/VL_OUT*/VL_SIG* macro invocations
  let match: RegExpExecArray | null
  MACRO_RE.lastIndex = 0
  while ((match = MACRO_RE.exec(headerContent)) !== null) {
    const dirKey = match[1] // IN, OUT, INOUT, SIG
    const name = match[3]
    const msb = parseInt(match[4], 10)
    const lsb = parseInt(match[5], 10)
    // match[6] is words count for VL_SIGW

    if (INTERNAL_EXCLUDE.has(name)) continue

    const width = msb - lsb + 1
    const direction = MACRO_MAP[dirKey] ?? 'internal'
    const cppType = cppTypeForWidth(width)

    signals.set(name, {
      name,
      width,
      direction,
      cppType,
      cppMember: `top->${name}`,
    })
  }

  // Strategy 2: Parse direct typed member declarations (CData/SData/IData/QData)
  // Only use these if we didn't already get signals from macros, or to fill in gaps
  MEMBER_RE.lastIndex = 0
  while ((match = MEMBER_RE.exec(headerContent)) !== null) {
    const cppType = match[1]
    const msb = match[2] !== undefined ? parseInt(match[2], 10) : undefined
    const lsb = match[3] !== undefined ? parseInt(match[3], 10) : undefined
    const name = match[4]

    if (INTERNAL_EXCLUDE.has(name)) continue
    if (signals.has(name)) continue // macro version takes precedence

    let width: number
    if (msb !== undefined && lsb !== undefined) {
      width = msb - lsb + 1
    } else {
      // Infer from type
      switch (cppType) {
        case 'CData':
          width = 8
          break
        case 'SData':
          width = 16
          break
        case 'IData':
          width = 32
          break
        case 'QData':
          width = 64
          break
        default:
          width = 32
      }
    }

    signals.set(name, {
      name,
      width,
      direction: 'internal', // Can't determine direction from plain member decl
      cppType,
      cppMember: `top->${name}`,
    })
  }

  // Strategy 3: VlWide<N> members
  WIDE_MEMBER_RE.lastIndex = 0
  while ((match = WIDE_MEMBER_RE.exec(headerContent)) !== null) {
    const words = parseInt(match[1], 10)
    const msb = match[2] !== undefined ? parseInt(match[2], 10) : undefined
    const lsb = match[3] !== undefined ? parseInt(match[3], 10) : undefined
    const name = match[4]

    if (INTERNAL_EXCLUDE.has(name)) continue
    if (signals.has(name)) continue

    const width = msb !== undefined && lsb !== undefined ? msb - lsb + 1 : words * 32

    signals.set(name, {
      name,
      width,
      direction: 'internal',
      cppType: `VlWide<${words}>`,
      cppMember: `top->${name}`,
    })
  }

  // Try to infer direction from port declarations in the header.
  // Verilator 5.x generates comments or sections labelled "// PORTS" containing
  // VL_IN*/VL_OUT* and a separate "// LOCAL SIGNALS" / "// LOCAL VARIABLES" section.
  // If we parsed from member decls only (Strategy 2), try to refine direction
  // by looking for port-section context.
  inferDirectionsFromSections(headerContent, signals)

  return Array.from(signals.values())
}

/**
 * Attempt to infer signal directions from section headers in the generated code.
 * Verilator 5.x headers have sections like:
 *   // PORTS
 *   // LOCAL SIGNALS
 *   // LOCAL VARIABLES
 */
function inferDirectionsFromSections(
  headerContent: string,
  signals: Map<string, SignalInfo>,
): void {
  // Look for patterns like:
  //   // Verilog input: top.clk
  //   // Verilog output: top.count
  const inputCommentRe = /\/\/\s*(?:Verilog\s+)?input.*?\b(\w+)\s*$/gm
  const outputCommentRe = /\/\/\s*(?:Verilog\s+)?output.*?\b(\w+)\s*$/gm

  let match: RegExpExecArray | null
  while ((match = inputCommentRe.exec(headerContent)) !== null) {
    const name = match[1]
    const sig = signals.get(name)
    if (sig && sig.direction === 'internal') {
      sig.direction = 'input'
    }
  }
  while ((match = outputCommentRe.exec(headerContent)) !== null) {
    const name = match[1]
    const sig = signals.get(name)
    if (sig && sig.direction === 'internal') {
      sig.direction = 'output'
    }
  }
}

/**
 * Guess direction of well-known signals by name convention.
 * Useful as a fallback when header parsing can't determine direction.
 */
export function guessDirection(name: string): 'input' | 'output' | 'internal' {
  const lower = name.toLowerCase()
  if (lower === 'clk' || lower === 'clock' || lower.startsWith('clk_')) return 'input'
  if (lower === 'rst' || lower === 'reset' || lower.startsWith('rst_') || lower.endsWith('_rst') || lower === 'reset_l' || lower === 'rst_n') return 'input'
  return 'internal'
}
