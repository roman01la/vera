/**
 * Bridge Worker
 *
 * Dedicated Web Worker that sits between Vera's simulation worker and the
 * ShpakBridge, handling the synchronization loop without blocking the UI.
 *
 * Protocol (Main <-> BridgeWorker):
 *   Main -> Worker:
 *     { type: "configure", config: BridgeConfig }
 *     { type: "connect", mode: "same-origin" | "broadcast" }
 *     { type: "disconnect" }
 *     { type: "sim-signals", signals: Record<string, number> }
 *         ^ simulation worker sends current output signal values
 *     { type: "tick" }
 *         ^ request one bridge synchronization cycle
 *
 *   Worker -> Main:
 *     { type: "configured", buffer: SharedArrayBuffer }
 *     { type: "connected" }
 *     { type: "disconnected" }
 *     { type: "error", message: string }
 *     { type: "ap-signals", signals: Record<string, number> }
 *         ^ ArduPilot response signals to inject into simulation
 *     { type: "metrics", tickCount: number, avgLatencyMs: number, lastLatencyMs: number }
 */

/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope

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

// ── State ──────────────────────────────────────────────────────────

let buffer: SharedArrayBuffer | null = null
let config: BridgeConfig | null = null
let connected = false
let channel: BroadcastChannel | null = null

// Index maps
const toApIndices = new Map<string, number>()
const fromApIndices = new Map<string, number>()
let toApMappings: SignalMapping[] = []
let fromApMappings: SignalMapping[] = []

// Metrics
let tickCount = 0
let avgLatencyMs = 0
let lastLatencyMs = 0

const CHANNEL_NAME = 'vera-shpak-bridge'
const METRICS_INTERVAL = 100 // emit metrics every N ticks

// ── Helpers ────────────────────────────────────────────────────────

function buildIndexMaps(cfg: BridgeConfig): void {
  toApIndices.clear()
  fromApIndices.clear()
  toApMappings = cfg.mappings.filter((m) => m.direction === 'to_ap')
  fromApMappings = cfg.mappings.filter((m) => m.direction === 'from_ap')

  let idx = 0
  for (const m of toApMappings) {
    toApIndices.set(m.verilogSignal, idx++)
  }
  for (const m of fromApMappings) {
    fromApIndices.set(m.verilogSignal, idx++)
  }
}

function readApSignals(): Record<string, number> {
  const result: Record<string, number> = {}
  if (!buffer) return result
  for (const [name, idx] of fromApIndices) {
    result[name] = readBridgeSignal(buffer, idx)
  }
  return result
}

function emitMetrics(): void {
  self.postMessage({
    type: 'metrics',
    tickCount,
    avgLatencyMs: Math.round(avgLatencyMs * 100) / 100,
    lastLatencyMs: Math.round(lastLatencyMs * 100) / 100,
  })
}

// ── BroadcastChannel handling ──────────────────────────────────────

let pendingResolve: (() => void) | null = null

function connectBroadcast(): void {
  if (!config || !buffer) {
    self.postMessage({ type: 'error', message: 'Not configured' })
    return
  }

  channel = new BroadcastChannel(CHANNEL_NAME)

  const timeout = setTimeout(() => {
    // Shpak not running — stay disconnected silently
    connected = false
    self.postMessage({ type: 'disconnected' })
  }, 3000)

  channel.onmessage = (ev: MessageEvent) => {
    const msg = ev.data
    if (!msg || typeof msg !== 'object') return

    if (msg.type === 'vera-bridge-ack') {
      clearTimeout(timeout)
      connected = true
      if (buffer) setStatus(buffer, STATUS_RUNNING)
      self.postMessage({ type: 'connected' })
    }

    if (msg.type === 'vera-bridge-response') {
      // Write response values into the from_ap region
      if (buffer && Array.isArray(msg.data)) {
        for (let i = 0; i < msg.data.length; i += 2) {
          writeBridgeSignal(buffer, msg.data[i], msg.data[i + 1])
        }
      }
      // Send AP signals to main thread
      self.postMessage({ type: 'ap-signals', signals: readApSignals() })
      // Resolve pending tick
      if (pendingResolve) {
        pendingResolve()
        pendingResolve = null
      }
    }
  }

  channel.onmessageerror = () => {
    clearTimeout(timeout)
    connected = false
    self.postMessage({ type: 'error', message: 'BroadcastChannel message error' })
  }

  // Send handshake
  channel.postMessage({
    type: 'vera-bridge-handshake',
    config,
  })
}

async function doTick(): Promise<void> {
  if (!buffer || !connected) return

  const t0 = performance.now()

  if (channel) {
    // Send to_ap values via BroadcastChannel
    const data: number[] = []
    for (const [_name, idx] of toApIndices) {
      data.push(idx, readBridgeSignal(buffer, idx))
    }

    const seq = readSequence(buffer)
    channel.postMessage({
      type: 'vera-bridge-signals',
      data,
      seq,
    })

    notifyBridgeUpdate(buffer)

    // Wait for response or timeout
    await new Promise<void>((resolve) => {
      pendingResolve = resolve
      setTimeout(() => {
        if (pendingResolve === resolve) {
          pendingResolve = null
          resolve()
        }
      }, 20)
    })
  } else {
    // same-origin: bump sequence and read immediately
    notifyBridgeUpdate(buffer)
    self.postMessage({ type: 'ap-signals', signals: readApSignals() })
  }

  const elapsed = performance.now() - t0
  lastLatencyMs = elapsed
  tickCount++
  const alpha = 0.05
  avgLatencyMs = avgLatencyMs === 0 ? elapsed : avgLatencyMs * (1 - alpha) + elapsed * alpha

  if (tickCount % METRICS_INTERVAL === 0) {
    emitMetrics()
  }
}

// ── Message handler ────────────────────────────────────────────────

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data
  if (!msg || typeof msg !== 'object') return

  try {
    switch (msg.type) {
      case 'configure': {
        config = msg.config as BridgeConfig
        buffer = createBridgeBuffer(config)
        buildIndexMaps(config)
        self.postMessage({ type: 'configured', buffer })
        break
      }

      case 'connect': {
        const mode = msg.mode ?? 'broadcast'
        if (mode === 'broadcast') {
          connectBroadcast()
        } else {
          // same-origin
          connected = true
          if (buffer) setStatus(buffer, STATUS_RUNNING)
          self.postMessage({ type: 'connected' })
        }
        break
      }

      case 'disconnect': {
        if (channel) {
          channel.close()
          channel = null
        }
        if (buffer) setStatus(buffer, STATUS_IDLE)
        connected = false
        pendingResolve = null
        tickCount = 0
        avgLatencyMs = 0
        lastLatencyMs = 0
        self.postMessage({ type: 'disconnected' })
        break
      }

      case 'sim-signals': {
        // Write simulation output values into the to_ap region
        if (!buffer) break
        const signals = msg.signals as Record<string, number>
        for (const [name, value] of Object.entries(signals)) {
          const idx = toApIndices.get(name)
          if (idx !== undefined) {
            writeBridgeSignal(buffer, idx, value)
          }
        }
        break
      }

      case 'tick': {
        await doTick()
        break
      }

      default:
        self.postMessage({ type: 'error', message: `Unknown bridge-worker message: ${msg.type}` })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    self.postMessage({ type: 'error', message })
  }
}

export {}
