<script setup lang="ts">
import SimControls from './SimControls.vue'
import { useProjectStore } from '../stores/project'
import { usePipeline } from '../composables/usePipeline'

const store = useProjectStore()
const pipeline = usePipeline()

function handleCompile() {
  pipeline.compile(store.buildMode, store.threaded ? 2 : 0)
}

function handleRun() {
  pipeline.run()
}

function handlePause() {
  pipeline.pause()
}

function handleStep() {
  pipeline.step()
}

function handleReset() {
  pipeline.reset()
}

const statusLabels: Record<string, string> = {
  idle: '',
  warming: 'Warming up...',
  verilating: 'Verilating...',
  compiling: 'Compiling...',
  ready: 'Ready',
  error: 'Error',
}
</script>

<template>
  <div class="toolbar">
    <span class="project-name">Vera</span>
    <SimControls
      @compile="handleCompile"
      @run="handleRun"
      @pause="handlePause"
      @step="handleStep"
      @reset="handleReset"
    />
    <div class="mode-toggle">
      <button
        :class="['mode-btn', { active: store.buildMode === 'debug' }]"
        @click="store.buildMode = 'debug'"
        title="Debug: VCD tracing enabled, slower"
      >Debug</button>
      <button
        :class="['mode-btn', { active: store.buildMode === 'release' }]"
        @click="store.buildMode = 'release'"
        title="Release: no tracing, max speed"
      >Release</button>
    </div>
    <label class="thread-toggle" title="Multi-threaded simulation (for large designs)">
      <input type="checkbox" v-model="store.threaded" />
      MT
    </label>
    <span
      v-if="store.compileStatus !== 'idle'"
      class="compile-status"
      :class="store.compileStatus"
    >
      {{ statusLabels[store.compileStatus] }}
    </span>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 12px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border);
  height: 36px;
  flex-shrink: 0;
}

.project-name {
  font-weight: bold;
  font-size: 14px;
  color: var(--accent);
  margin-right: 12px;
}

.mode-toggle {
  display: flex;
  gap: 0;
  border: 1px solid var(--border);
  border-radius: 3px;
  overflow: hidden;
}

.mode-btn {
  padding: 2px 8px;
  font-size: 11px;
  background: transparent;
  color: var(--text-secondary);
  border: none;
  cursor: pointer;
}

.mode-btn.active {
  background: var(--accent);
  color: var(--bg-primary);
}

.mode-btn:hover:not(.active) {
  background: var(--bg-tertiary);
}

.compile-status {
  font-size: 11px;
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 2px;
}

.compile-status.warming {
  color: var(--text-secondary);
}

.compile-status.verilating,
.compile-status.compiling {
  color: var(--warning);
}

.compile-status.ready {
  color: var(--success);
}

.compile-status.error {
  color: var(--error);
}

.thread-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
}

.thread-toggle input {
  margin: 0;
}
</style>
