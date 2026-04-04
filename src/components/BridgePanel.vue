<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useProjectStore } from '../stores/project'
import type { APInterfaceType, BridgeConfig } from '../bridge/signal-protocol'
import { DEFAULT_BUFFER_SIZE } from '../bridge/signal-protocol'
import { ShpakBridge } from '../bridge/shpak-bridge'
import type { BridgeStatus, BridgeMetrics } from '../bridge/shpak-bridge'

const store = useProjectStore()

// ── Bridge instance ──────────────────────────────────────────────

const bridge = new ShpakBridge()

// ── Reactive state ───────────────────────────────────────────────

const connectionMode = ref<'same-origin' | 'broadcast'>('broadcast')
const clockRatio = ref(250) // default: 100kHz sim / 400Hz AP = 250
const metrics = ref<BridgeMetrics>({ tickCount: 0, avgLatencyMs: 0, lastLatencyMs: 0 })
const liveSignals = ref<Map<string, number>>(new Map())

const apInterfaceTypes: APInterfaceType[] = [
  'pwm', 'gpio', 'spi_mosi', 'spi_miso', 'i2c_sda', 'uart_tx', 'uart_rx', 'adc',
]

// ── Derived state ────────────────────────────────────────────────

const isConnected = computed(() => store.bridgeStatus === 'connected')
const isConnecting = computed(() => store.bridgeStatus === 'connecting')
const hasMappings = computed(() => store.bridgeMappings.length > 0)

const statusLabel = computed(() => {
  switch (store.bridgeStatus) {
    case 'connected': return 'Connected'
    case 'connecting': return 'Connecting...'
    case 'error': return 'Error'
    default: return 'Disconnected'
  }
})

const statusClass = computed(() => `status-${store.bridgeStatus}`)

// ── Mapping editor ───────────────────────────────────────────────

function addMapping() {
  store.bridgeMappings.push({
    verilogSignal: '',
    apInterface: 'pwm',
    channel: 0,
    direction: 'to_ap',
    width: 1,
  })
}

function removeMapping(index: number) {
  store.bridgeMappings.splice(index, 1)
}

// ── Connect / Disconnect ─────────────────────────────────────────

async function handleConnect() {
  if (store.bridgeMappings.length === 0) return

  const config: BridgeConfig = {
    mappings: [...store.bridgeMappings],
    clockRatio: clockRatio.value,
    bufferSize: DEFAULT_BUFFER_SIZE,
  }

  bridge.configure(config)

  try {
    await bridge.connect(connectionMode.value)
  } catch {
    store.bridgeStatus = 'error'
  }
}

function handleDisconnect() {
  bridge.disconnect()
}

// ── Metrics polling ──────────────────────────────────────────────

let metricsTimer: ReturnType<typeof setInterval> | null = null

function startMetricsPolling() {
  metricsTimer = setInterval(() => {
    if (bridge.isConnected()) {
      metrics.value = bridge.getMetrics()
      liveSignals.value = bridge.readSignals()
    }
  }, 250)
}

function stopMetricsPolling() {
  if (metricsTimer !== null) {
    clearInterval(metricsTimer)
    metricsTimer = null
  }
}

// ── Status subscription ──────────────────────────────────────────

let unsubscribe: (() => void) | null = null

onMounted(() => {
  unsubscribe = bridge.onStatusChange((status: BridgeStatus) => {
    store.bridgeStatus = status
  })
  startMetricsPolling()
})

onUnmounted(() => {
  stopMetricsPolling()
  if (unsubscribe) unsubscribe()
  bridge.disconnect()
})
</script>

<template>
  <div class="panel">
    <div class="panel-header">
      Shpak Bridge
      <span :class="['status-dot', statusClass]" />
      <span class="status-text">{{ statusLabel }}</span>
    </div>
    <div class="panel-body">
      <!-- Connection controls -->
      <div class="section">
        <div class="section-title">Connection</div>
        <div class="row">
          <label class="label">Mode</label>
          <select v-model="connectionMode" :disabled="isConnected" class="select">
            <option value="broadcast">BroadcastChannel</option>
            <option value="same-origin">Same-origin (SAB)</option>
          </select>
        </div>
        <div class="row">
          <label class="label">Clock ratio</label>
          <input
            v-model.number="clockRatio"
            type="number"
            min="1"
            :disabled="isConnected"
            class="input"
          />
          <span class="hint">Vera cycles per AP tick</span>
        </div>
        <div class="row">
          <button
            v-if="!isConnected"
            :disabled="isConnecting || !hasMappings"
            @click="handleConnect"
          >
            Connect
          </button>
          <button v-else @click="handleDisconnect">Disconnect</button>
        </div>
      </div>

      <!-- Signal mappings -->
      <div class="section">
        <div class="section-title">
          Signal Mappings
          <button class="btn-small" :disabled="isConnected" @click="addMapping">+ Add</button>
        </div>
        <div v-if="store.bridgeMappings.length === 0" class="empty">
          No signal mappings. Add a mapping to connect Verilog signals to ArduPilot.
        </div>
        <table v-else class="mapping-table">
          <thead>
            <tr>
              <th>Verilog Signal</th>
              <th>AP Interface</th>
              <th>Ch</th>
              <th>Dir</th>
              <th>Width</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(m, i) in store.bridgeMappings" :key="i">
              <td>
                <input
                  v-model="m.verilogSignal"
                  :disabled="isConnected"
                  class="input input-full"
                  placeholder="e.g. pwm_out"
                />
              </td>
              <td>
                <select v-model="m.apInterface" :disabled="isConnected" class="select">
                  <option v-for="t in apInterfaceTypes" :key="t" :value="t">{{ t }}</option>
                </select>
              </td>
              <td>
                <input
                  v-model.number="m.channel"
                  type="number"
                  min="0"
                  :disabled="isConnected"
                  class="input input-narrow"
                />
              </td>
              <td>
                <select v-model="m.direction" :disabled="isConnected" class="select">
                  <option value="to_ap">to AP</option>
                  <option value="from_ap">from AP</option>
                </select>
              </td>
              <td>
                <input
                  v-model.number="m.width"
                  type="number"
                  min="1"
                  max="64"
                  :disabled="isConnected"
                  class="input input-narrow"
                />
              </td>
              <td>
                <button
                  class="btn-small btn-danger"
                  :disabled="isConnected"
                  @click="removeMapping(i)"
                >x</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Live signal values -->
      <div v-if="isConnected" class="section">
        <div class="section-title">Live Signals</div>
        <div v-if="liveSignals.size === 0" class="empty">Waiting for data...</div>
        <div v-else class="signal-list">
          <div v-for="[name, value] in liveSignals" :key="name" class="signal-row">
            <span class="signal-name">{{ name }}</span>
            <span class="signal-value">{{ value.toFixed(4) }}</span>
          </div>
        </div>
      </div>

      <!-- Metrics -->
      <div v-if="isConnected" class="section">
        <div class="section-title">Metrics</div>
        <div class="metrics-grid">
          <div class="metric">
            <span class="metric-label">Ticks</span>
            <span class="metric-value">{{ metrics.tickCount }}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Avg latency</span>
            <span class="metric-value">{{ metrics.avgLatencyMs.toFixed(2) }} ms</span>
          </div>
          <div class="metric">
            <span class="metric-label">Last latency</span>
            <span class="metric-value">{{ metrics.lastLatencyMs.toFixed(2) }} ms</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.status-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-left: 8px;
  vertical-align: middle;
}

.status-disconnected {
  background: var(--text-secondary);
}

.status-connecting {
  background: var(--warning);
  animation: pulse 1s infinite;
}

.status-connected {
  background: var(--success);
}

.status-error {
  background: var(--error);
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.status-text {
  font-size: 10px;
  margin-left: 4px;
  color: var(--text-secondary);
  text-transform: none;
  letter-spacing: 0;
}

.section {
  margin-bottom: 12px;
}

.section-title {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-secondary);
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.label {
  font-size: 12px;
  color: var(--text-secondary);
  min-width: 80px;
}

.hint {
  font-size: 10px;
  color: var(--text-secondary);
}

.input {
  background: var(--bg-primary);
  color: var(--text-primary);
  border: 1px solid var(--border);
  padding: 2px 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  border-radius: 2px;
  width: 80px;
}

.input-full {
  width: 100%;
}

.input-narrow {
  width: 48px;
}

.select {
  background: var(--bg-primary);
  color: var(--text-primary);
  border: 1px solid var(--border);
  padding: 2px 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  border-radius: 2px;
}

.btn-small {
  font-size: 10px;
  padding: 1px 6px;
}

.btn-danger:hover {
  background: var(--error);
}

.mapping-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}

.mapping-table th {
  text-align: left;
  color: var(--text-secondary);
  padding: 2px 4px;
  border-bottom: 1px solid var(--border);
  font-weight: normal;
}

.mapping-table td {
  padding: 2px 4px;
  border-bottom: 1px solid var(--border);
}

.signal-list {
  font-size: 12px;
}

.signal-row {
  display: flex;
  justify-content: space-between;
  padding: 2px 4px;
  border-bottom: 1px solid var(--border);
}

.signal-row:hover {
  background: var(--bg-tertiary);
}

.signal-name {
  color: var(--success);
}

.signal-value {
  color: var(--warning);
  font-variant-numeric: tabular-nums;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.metric-label {
  font-size: 10px;
  color: var(--text-secondary);
  text-transform: uppercase;
}

.metric-value {
  font-size: 13px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.empty {
  color: var(--text-secondary);
  padding: 8px;
  font-size: 12px;
}
</style>
