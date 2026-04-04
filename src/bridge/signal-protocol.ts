/**
 * SharedArrayBuffer layout and signal mapping between Verilator signals
 * and ArduPilot SITL interfaces.
 *
 * Buffer layout:
 *   Offset  0-3:    Uint32  sequence counter (Atomics)
 *   Offset  4-7:    Uint32  status flags (0=idle, 1=running, 2=paused, 3=error)
 *   Offset  8-11:   Uint32  vera->ap signal count
 *   Offset  12-15:  Uint32  ap->vera signal count
 *   Offset  16-1023: reserved
 *   Offset  1024+:  signal data region
 *     Each signal slot: 8 bytes Float64 value + 4 bytes Uint32 metadata
 *     Slot size = 12 bytes
 */

// ── Types ──────────────────────────────────────────────────────────

export type APInterfaceType =
  | 'pwm'
  | 'gpio'
  | 'spi_mosi'
  | 'spi_miso'
  | 'i2c_sda'
  | 'uart_tx'
  | 'uart_rx'
  | 'adc'

export interface SignalMapping {
  /** Name of the Verilog signal (e.g., "pwm_out") */
  verilogSignal: string
  /** ArduPilot interface type */
  apInterface: APInterfaceType
  /** ArduPilot channel/pin number */
  channel: number
  /** Direction from hardware perspective */
  direction: 'to_ap' | 'from_ap'
  /** Bit width */
  width: number
}

export interface BridgeConfig {
  /** Signal mappings between Verilog ports and ArduPilot */
  mappings: SignalMapping[]
  /** Simulation clock ratio: how many Vera sim cycles per ArduPilot tick (400Hz) */
  clockRatio: number
  /** SharedArrayBuffer size in bytes */
  bufferSize: number
}

// ── Layout constants ───────────────────────────────────────────────

/** Byte offset of the Uint32 sequence counter (used with Atomics) */
export const OFFSET_SEQUENCE = 0
/** Byte offset of the Uint32 status flags */
export const OFFSET_STATUS = 4
/** Byte offset of the Uint32 vera->ap signal count */
export const OFFSET_VERA_TO_AP_COUNT = 8
/** Byte offset of the Uint32 ap->vera signal count */
export const OFFSET_AP_TO_VERA_COUNT = 12
/** Start of the signal data region */
export const OFFSET_SIGNALS = 1024
/** Bytes per signal slot: 8 (Float64 value) + 4 (Uint32 metadata/timestamp) */
export const SLOT_SIZE = 12

/** Default buffer size — enough for 80 signals */
export const DEFAULT_BUFFER_SIZE = OFFSET_SIGNALS + 80 * SLOT_SIZE

// Status flag values
export const STATUS_IDLE = 0
export const STATUS_RUNNING = 1
export const STATUS_PAUSED = 2
export const STATUS_ERROR = 3

// ── Buffer creation ────────────────────────────────────────────────

/**
 * Create and initialize a SharedArrayBuffer for the bridge.
 * All header fields are zeroed; signal counts are written from config.
 */
export function createBridgeBuffer(config: BridgeConfig): SharedArrayBuffer {
  const toApCount = config.mappings.filter((m) => m.direction === 'to_ap').length
  const fromApCount = config.mappings.filter((m) => m.direction === 'from_ap').length
  const totalSlots = toApCount + fromApCount
  const neededSize = OFFSET_SIGNALS + totalSlots * SLOT_SIZE
  const size = Math.max(config.bufferSize, neededSize)

  const sab = new SharedArrayBuffer(size)
  const view = new DataView(sab)

  // Zero the header (SharedArrayBuffer is already zeroed, but be explicit)
  view.setUint32(OFFSET_SEQUENCE, 0, true)
  view.setUint32(OFFSET_STATUS, STATUS_IDLE, true)
  view.setUint32(OFFSET_VERA_TO_AP_COUNT, toApCount, true)
  view.setUint32(OFFSET_AP_TO_VERA_COUNT, fromApCount, true)

  return sab
}

// ── Signal read/write ──────────────────────────────────────────────

/**
 * Compute the byte offset of a signal slot by index.
 * Signals 0..N-1 are to_ap, N..N+M-1 are from_ap.
 */
function slotOffset(index: number): number {
  return OFFSET_SIGNALS + index * SLOT_SIZE
}

/**
 * Write a signal value (Float64, little-endian) into the buffer.
 * Also bumps the metadata word as a write counter.
 */
export function writeBridgeSignal(
  buffer: SharedArrayBuffer,
  index: number,
  value: number,
): void {
  const view = new DataView(buffer)
  const off = slotOffset(index)
  view.setFloat64(off, value, true)
  // Metadata: atomically increment per-slot write counter (Int32 at off+8)
  const i32 = new Int32Array(buffer, off + 8, 1)
  Atomics.add(i32, 0, 1)
}

/**
 * Read a signal value (Float64, little-endian) from the buffer.
 */
export function readBridgeSignal(
  buffer: SharedArrayBuffer,
  index: number,
): number {
  const view = new DataView(buffer)
  return view.getFloat64(slotOffset(index), true)
}

// ── Atomics synchronization ────────────────────────────────────────

/**
 * Increment the sequence counter and notify all waiters.
 * Call this after writing a batch of signals.
 */
export function notifyBridgeUpdate(buffer: SharedArrayBuffer): void {
  const i32 = new Int32Array(buffer)
  // Sequence counter is at byte 0, which is Int32Array index 0
  Atomics.add(i32, 0, 1)
  Atomics.notify(i32, 0)
}

/**
 * Wait for a sequence counter change (blocking).
 * Returns true if woken by notify, false on timeout.
 *
 * @param buffer   The SharedArrayBuffer
 * @param lastSeq  The sequence number we last observed
 * @param timeoutMs  Maximum wait time in ms (default 50)
 */
export function waitBridgeUpdate(
  buffer: SharedArrayBuffer,
  lastSeq: number,
  timeoutMs = 50,
): boolean {
  const i32 = new Int32Array(buffer)
  const result = Atomics.wait(i32, 0, lastSeq, timeoutMs)
  return result === 'ok'
}

/**
 * Read the current sequence counter (non-blocking).
 */
export function readSequence(buffer: SharedArrayBuffer): number {
  const i32 = new Int32Array(buffer)
  return Atomics.load(i32, 0)
}

/**
 * Set the status flag in the buffer.
 */
export function setStatus(buffer: SharedArrayBuffer, status: number): void {
  const view = new DataView(buffer)
  view.setUint32(OFFSET_STATUS, status, true)
}

/**
 * Read the status flag from the buffer.
 */
export function getStatus(buffer: SharedArrayBuffer): number {
  const view = new DataView(buffer)
  return view.getUint32(OFFSET_STATUS, true)
}
