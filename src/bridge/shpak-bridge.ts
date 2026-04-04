/**
 * ShpakBridge — coordinates data exchange between Vera's Verilator simulation
 * and Shpak's ArduPilot SITL worker.
 *
 * Two connection modes:
 *   "same-origin"  — passes SharedArrayBuffer via postMessage to Shpak's worker
 *   "broadcast"    — uses BroadcastChannel for cross-origin IPC (initial default)
 */

import {
  createBridgeBuffer,
  writeBridgeSignal,
  readBridgeSignal,
  notifyBridgeUpdate,
  readSequence,
  setStatus,
  STATUS_RUNNING,
  STATUS_IDLE,
} from './signal-protocol'
import type { BridgeConfig, SignalMapping } from './signal-protocol'

// ── Types ──────────────────────────────────────────────────────────

export type ConnectionMode = 'same-origin' | 'broadcast'

export type BridgeStatus = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface BridgeMetrics {
  /** Total ticks processed */
  tickCount: number
  /** Average round-trip latency in ms (rolling window) */
  avgLatencyMs: number
  /** Last measured latency in ms */
  lastLatencyMs: number
}

// ── BroadcastChannel protocol messages ─────────────────────────────

interface BridgeHandshake {
  type: 'vera-bridge-handshake'
  config: BridgeConfig
}

interface BridgeAck {
  type: 'vera-bridge-ack'
}

interface BridgeSignalUpdate {
  type: 'vera-bridge-signals'
  /** Flat array of [index, value, index, value, ...] for changed signals */
  data: number[]
  seq: number
}

interface BridgeSignalResponse {
  type: 'vera-bridge-response'
  /** Flat array of [index, value, ...] from ArduPilot side */
  data: number[]
  seq: number
}

type BridgeMessage = BridgeHandshake | BridgeAck | BridgeSignalUpdate | BridgeSignalResponse

// ── Channel name ───────────────────────────────────────────────────

const CHANNEL_NAME = 'vera-shpak-bridge'

// ── ShpakBridge ────────────────────────────────────────────────────

export class ShpakBridge {
  private buffer: SharedArrayBuffer | null = null
  private config: BridgeConfig | null = null
  private connected = false
  private mode: ConnectionMode = 'broadcast'
  private channel: BroadcastChannel | null = null
  private metrics: BridgeMetrics = { tickCount: 0, avgLatencyMs: 0, lastLatencyMs: 0 }
  private statusCallbacks: Array<(status: BridgeStatus) => void> = []
  private pendingResolve: (() => void) | null = null

  // Index maps built from config
  private toApIndices: Map<string, number> = new Map()
  private fromApIndices: Map<string, number> = new Map()
  private toApMappings: SignalMapping[] = []
  private fromApMappings: SignalMapping[] = []

  // ── Configuration ──────────────────────────────────────────────

  /**
   * Create the bridge with a signal mapping configuration.
   * Allocates the SharedArrayBuffer.
   */
  configure(config: BridgeConfig): void {
    this.config = config
    this.buffer = createBridgeBuffer(config)

    // Build index maps: to_ap signals come first, then from_ap
    this.toApMappings = config.mappings.filter((m) => m.direction === 'to_ap')
    this.fromApMappings = config.mappings.filter((m) => m.direction === 'from_ap')

    let idx = 0
    for (const m of this.toApMappings) {
      this.toApIndices.set(m.verilogSignal, idx++)
    }
    for (const m of this.fromApMappings) {
      this.fromApIndices.set(m.verilogSignal, idx++)
    }
  }

  // ── Connection ─────────────────────────────────────────────────

  /**
   * Connect to Shpak.
   * In "broadcast" mode, opens a BroadcastChannel and sends a handshake.
   * In "same-origin" mode, expects the caller to pass the SAB to Shpak's worker.
   */
  async connect(mode: ConnectionMode = 'broadcast'): Promise<void> {
    if (!this.config || !this.buffer) {
      throw new Error('Bridge not configured. Call configure() first.')
    }

    this.mode = mode
    this.emitStatus('connecting')

    if (mode === 'broadcast') {
      await this.connectBroadcast()
    } else {
      // same-origin: mark as connected immediately.
      // The consumer is responsible for passing the SAB to the target worker.
      this.connected = true
      setStatus(this.buffer, STATUS_RUNNING)
      this.emitStatus('connected')
    }
  }

  private connectBroadcast(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.channel = new BroadcastChannel(CHANNEL_NAME)

      const timeout = setTimeout(() => {
        // Don't reject — Shpak may not be running yet.
        // Stay in connecting state; we'll silently no-op on ticks.
        this.connected = false
        this.emitStatus('disconnected')
        resolve()
      }, 3000)

      this.channel.onmessage = (ev: MessageEvent<BridgeMessage>) => {
        const msg = ev.data
        if (!msg || typeof msg !== 'object') return

        if (msg.type === 'vera-bridge-ack') {
          clearTimeout(timeout)
          this.connected = true
          if (this.buffer) setStatus(this.buffer, STATUS_RUNNING)
          this.emitStatus('connected')
          resolve()
        }

        if (msg.type === 'vera-bridge-response') {
          this.handleBroadcastResponse(msg)
        }
      }

      this.channel.onmessageerror = () => {
        clearTimeout(timeout)
        this.connected = false
        this.emitStatus('error')
        reject(new Error('BroadcastChannel message error'))
      }

      // Send handshake
      const handshake: BridgeHandshake = {
        type: 'vera-bridge-handshake',
        config: this.config!,
      }
      this.channel.postMessage(handshake)
    })
  }

  private handleBroadcastResponse(msg: BridgeSignalResponse): void {
    if (!this.buffer) return

    // Write response signal values into the from_ap region of the buffer
    for (let i = 0; i < msg.data.length; i += 2) {
      const index = msg.data[i]
      const value = msg.data[i + 1]
      writeBridgeSignal(this.buffer, index, value)
    }

    // Resolve any pending tick
    if (this.pendingResolve) {
      this.pendingResolve()
      this.pendingResolve = null
    }
  }

  // ── Signal I/O ─────────────────────────────────────────────────

  /**
   * Write Vera simulation output signals to the bridge buffer.
   * Keys are Verilog signal names from the mapping.
   */
  writeSignals(signals: Map<string, number>): void {
    if (!this.buffer) return

    for (const [name, value] of signals) {
      const idx = this.toApIndices.get(name)
      if (idx !== undefined) {
        writeBridgeSignal(this.buffer, idx, value)
      }
    }
  }

  /**
   * Read ArduPilot output signals from the bridge buffer.
   * Returns a map of Verilog signal name -> value for from_ap signals.
   */
  readSignals(): Map<string, number> {
    const result = new Map<string, number>()
    if (!this.buffer) return result

    for (const [name, idx] of this.fromApIndices) {
      result.set(name, readBridgeSignal(this.buffer, idx))
    }
    return result
  }

  // ── Tick ───────────────────────────────────────────────────────

  /**
   * Synchronize one tick:
   * 1. Write vera signals already in the buffer
   * 2. Notify the remote side
   * 3. Wait for response (broadcast) or return immediately (same-origin/no-op)
   */
  async tick(): Promise<void> {
    if (!this.buffer || !this.connected) return

    const t0 = performance.now()

    if (this.mode === 'broadcast' && this.channel) {
      // Send current to_ap values via BroadcastChannel
      const data: number[] = []
      for (const [, idx] of this.toApIndices) {
        data.push(idx, readBridgeSignal(this.buffer, idx))
      }

      const seq = readSequence(this.buffer)
      const update: BridgeSignalUpdate = {
        type: 'vera-bridge-signals',
        data,
        seq,
      }
      this.channel.postMessage(update)

      // Notify via Atomics as well (for same-origin consumers)
      notifyBridgeUpdate(this.buffer)

      // Wait for response with timeout
      await new Promise<void>((resolve) => {
        this.pendingResolve = resolve
        setTimeout(() => {
          if (this.pendingResolve === resolve) {
            this.pendingResolve = null
            resolve() // timeout — don't block simulation
          }
        }, 20)
      })
    } else {
      // same-origin: just bump the sequence counter
      notifyBridgeUpdate(this.buffer)
    }

    const elapsed = performance.now() - t0
    this.metrics.lastLatencyMs = elapsed
    this.metrics.tickCount++
    // Exponential moving average
    const alpha = 0.05
    this.metrics.avgLatencyMs =
      this.metrics.avgLatencyMs === 0
        ? elapsed
        : this.metrics.avgLatencyMs * (1 - alpha) + elapsed * alpha
  }

  // ── Disconnect ─────────────────────────────────────────────────

  disconnect(): void {
    if (this.channel) {
      this.channel.close()
      this.channel = null
    }
    if (this.buffer) {
      setStatus(this.buffer, STATUS_IDLE)
    }
    this.connected = false
    this.pendingResolve = null
    this.emitStatus('disconnected')
  }

  // ── Accessors ──────────────────────────────────────────────────

  getBuffer(): SharedArrayBuffer | null {
    return this.buffer
  }

  getConfig(): BridgeConfig | null {
    return this.config
  }

  isConnected(): boolean {
    return this.connected
  }

  getMetrics(): BridgeMetrics {
    return { ...this.metrics }
  }

  getToApMappings(): SignalMapping[] {
    return this.toApMappings
  }

  getFromApMappings(): SignalMapping[] {
    return this.fromApMappings
  }

  // ── Status callbacks ───────────────────────────────────────────

  onStatusChange(cb: (status: BridgeStatus) => void): () => void {
    this.statusCallbacks.push(cb)
    return () => {
      this.statusCallbacks = this.statusCallbacks.filter((c) => c !== cb)
    }
  }

  private emitStatus(status: BridgeStatus): void {
    for (const cb of this.statusCallbacks) {
      cb(status)
    }
  }
}
