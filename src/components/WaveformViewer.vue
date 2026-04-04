<script setup lang="ts">
import { ref, computed } from 'vue'
import { useProjectStore } from '../stores/project'

const store = useProjectStore()

const showVcd = ref(false)

const vcdData = computed(() => store.vcdData)
const hasData = computed(() => vcdData.value.length > 0)

function toggleView() {
  showVcd.value = !showVcd.value
}
</script>

<template>
  <div class="panel">
    <div class="panel-header">
      Waveform Viewer
      <div class="header-actions">
        <button v-if="hasData" @click="toggleView" class="small-btn">
          {{ showVcd ? 'Show Surfer' : 'Show VCD' }}
        </button>
      </div>
    </div>
    <div class="panel-body waveform-body">
      <div v-if="showVcd && hasData" class="vcd-view">
        <pre class="vcd-pre">{{ vcdData }}</pre>
      </div>
      <div v-else class="surfer-container">
        <iframe
          v-if="hasData"
          src="https://app.surfer-project.org/"
          class="surfer-iframe"
          sandbox="allow-scripts allow-same-origin"
          title="Surfer Waveform Viewer"
        ></iframe>
        <div v-else class="overlay-hint">
          Run a simulation to view waveforms.
        </div>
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

.header-actions {
  display: flex;
  gap: 4px;
}

.small-btn {
  padding: 1px 6px;
  font-size: 10px;
}

.waveform-body {
  position: relative;
  padding: 0;
}

.surfer-container {
  position: relative;
  width: 100%;
  height: 100%;
}

.surfer-iframe {
  width: 100%;
  height: 100%;
  border: none;
  background: #111;
}

.overlay-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
  padding: 12px;
  background: rgba(30, 30, 30, 0.9);
  border-radius: 4px;
  pointer-events: none;
}

.vcd-view {
  width: 100%;
  height: 100%;
  overflow: auto;
}

.vcd-pre {
  font-size: 11px;
  line-height: 1.4;
  padding: 8px;
  margin: 0;
  white-space: pre;
  color: var(--text-primary);
}
</style>
