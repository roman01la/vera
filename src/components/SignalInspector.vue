<script setup lang="ts">
import { ref, computed } from 'vue'
import { useProjectStore } from '../stores/project'

const store = useProjectStore()

const emit = defineEmits<{
  addToWaveform: [signalName: string]
}>()

type ValueFormat = 'hex' | 'dec' | 'bin'
const displayFormat = ref<ValueFormat>('hex')

function formatValue(value: string, width: number, fmt: ValueFormat): string {
  // Parse the value as a number (handle Verilog-style literals or plain numbers)
  const num = parseInt(value, 10)
  if (isNaN(num)) return value

  switch (fmt) {
    case 'hex':
      return '0x' + num.toString(16).toUpperCase().padStart(Math.ceil(width / 4), '0')
    case 'bin':
      return '0b' + num.toString(2).padStart(width, '0')
    case 'dec':
    default:
      return num.toString(10)
  }
}

const directionIcon: Record<string, string> = {
  input: 'I',
  output: 'O',
  internal: '-',
}

const sortedSignals = computed(() => {
  return [...store.signals].sort((a, b) => {
    const order = { input: 0, output: 1, internal: 2 }
    return (order[a.direction] ?? 2) - (order[b.direction] ?? 2)
  })
})
</script>

<template>
  <div class="panel">
    <div class="panel-header">
      Signal Inspector
      <div class="format-toggle">
        <button
          v-for="fmt in (['hex', 'dec', 'bin'] as const)"
          :key="fmt"
          :class="{ active: displayFormat === fmt }"
          @click="displayFormat = fmt"
        >
          {{ fmt.toUpperCase() }}
        </button>
      </div>
    </div>
    <div class="panel-body">
      <div v-if="sortedSignals.length > 0" class="signal-tree">
        <div
          v-for="sig in sortedSignals"
          :key="sig.name"
          class="signal-row"
          @click="emit('addToWaveform', sig.name)"
          title="Click to add to waveform viewer"
        >
          <span class="signal-dir" :class="sig.direction">
            {{ directionIcon[sig.direction] }}
          </span>
          <span class="signal-name" :class="sig.direction">
            {{ sig.name }}
          </span>
          <span class="signal-width">[{{ sig.width - 1 }}:0]</span>
          <span class="signal-value">
            {{ formatValue(sig.value, sig.width, displayFormat) }}
          </span>
        </div>
      </div>
      <div v-else class="empty">
        No signals. Run a simulation to inspect signals.
      </div>
    </div>
  </div>
</template>

<style scoped>
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.format-toggle {
  display: flex;
  gap: 2px;
}

.format-toggle button {
  padding: 1px 5px;
  font-size: 10px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
}

.format-toggle button.active {
  background: var(--accent);
  color: #fff;
}

.signal-tree {
  font-size: 12px;
}

.signal-row {
  display: flex;
  gap: 8px;
  padding: 2px 4px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  align-items: center;
}

.signal-row:hover {
  background: var(--bg-tertiary);
}

.signal-dir {
  font-size: 10px;
  font-weight: bold;
  width: 14px;
  text-align: center;
  flex-shrink: 0;
}

.signal-dir.input {
  color: var(--accent);
}

.signal-dir.output {
  color: var(--success);
}

.signal-dir.internal {
  color: var(--text-secondary);
}

.signal-name {
  white-space: nowrap;
}

.signal-name.input {
  color: var(--accent);
}

.signal-name.output {
  color: var(--success);
}

.signal-name.internal {
  color: var(--text-primary);
}

.signal-width {
  color: var(--text-secondary);
  font-size: 11px;
}

.signal-value {
  color: var(--warning);
  margin-left: auto;
  font-family: var(--font-mono);
  white-space: nowrap;
}

.empty {
  color: var(--text-secondary);
  padding: 8px;
  font-size: 12px;
}
</style>
