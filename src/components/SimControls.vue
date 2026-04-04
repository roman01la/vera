<script setup lang="ts">
import { ref, watch } from 'vue'
import { useProjectStore } from '../stores/project'

const store = useProjectStore()

const emit = defineEmits<{
  compile: []
  run: []
  pause: []
  step: []
  reset: []
}>()

// Compute clock speed from cycle count rate
const clockSpeed = ref('')
let lastCycles = 0
let lastTime = 0
let speedInterval: ReturnType<typeof setInterval> | null = null

function formatSpeed(hz: number): string {
  if (hz >= 1_000_000) return (hz / 1_000_000).toFixed(1) + ' MHz'
  if (hz >= 1_000) return (hz / 1_000).toFixed(1) + ' kHz'
  return hz.toFixed(0) + ' Hz'
}

watch(() => store.simStatus, (status) => {
  if (status === 'running') {
    lastCycles = store.cycleCount
    lastTime = performance.now()
    speedInterval = setInterval(() => {
      const now = performance.now()
      const dt = (now - lastTime) / 1000
      if (dt > 0) {
        const dc = store.cycleCount - lastCycles
        clockSpeed.value = formatSpeed(dc / dt)
        lastCycles = store.cycleCount
        lastTime = now
      }
    }, 500)
  } else {
    if (speedInterval) {
      clearInterval(speedInterval)
      speedInterval = null
    }
  }
})
</script>

<template>
  <div class="sim-controls">
    <button
      @click="emit('compile')"
      :disabled="store.compileStatus === 'verilating' || store.compileStatus === 'compiling'"
    >
      Compile
    </button>
    <button
      @click="emit('run')"
      :disabled="store.simStatus === 'running'"
    >
      Run
    </button>
    <button
      @click="emit('pause')"
      :disabled="store.simStatus !== 'running'"
    >
      Pause
    </button>
    <button @click="emit('step')">
      Step
    </button>
    <button @click="emit('reset')">
      Reset
    </button>
    <span class="cycle-counter">Cycle: {{ store.cycleCount }}</span>
    <span v-if="clockSpeed" class="clock-speed">{{ clockSpeed }}</span>
  </div>
</template>

<style scoped>
.sim-controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cycle-counter {
  margin-left: 12px;
  color: var(--success);
  font-size: 12px;
}

.clock-speed {
  color: var(--accent);
  font-size: 12px;
}
</style>
