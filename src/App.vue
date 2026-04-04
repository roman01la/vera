<script setup lang="ts">
import { ref } from 'vue'
import { Splitpanes, Pane } from 'splitpanes'
import 'splitpanes/dist/splitpanes.css'

import Toolbar from './components/Toolbar.vue'
import FileExplorer from './components/FileExplorer.vue'
import Editor from './components/Editor.vue'
import Console from './components/Console.vue'
import WaveformViewer from './components/WaveformViewer.vue'
import SignalInspector from './components/SignalInspector.vue'
import BridgePanel from './components/BridgePanel.vue'
import { useProjectStore } from './stores/project'

const store = useProjectStore()

function handleAddToWaveform(signalName: string) {
  store.addConsoleMessage('info', `Added signal "${signalName}" to waveform viewer`)
  // TODO: pass signal to Surfer when programmatic API is available
}
const rightTab = ref<'signals' | 'bridge'>('signals')
</script>

<template>
  <div class="app-layout">
    <Toolbar />
    <Splitpanes class="main-panes">
      <Pane :size="15" :min-size="10">
        <FileExplorer />
      </Pane>
      <Pane :size="50">
        <Splitpanes horizontal>
          <Pane :size="70">
            <Editor />
          </Pane>
          <Pane :size="30">
            <Console :messages="store.consoleMessages" />
          </Pane>
        </Splitpanes>
      </Pane>
      <Pane :size="35">
        <Splitpanes horizontal>
          <Pane :size="60">
            <WaveformViewer />
          </Pane>
          <Pane :size="40">
            <div class="tabbed-panel">
              <div class="tab-bar">
                <button
                  :class="['tab-btn', { active: rightTab === 'signals' }]"
                  @click="rightTab = 'signals'"
                >Signals</button>
                <button
                  :class="['tab-btn', { active: rightTab === 'bridge' }]"
                  @click="rightTab = 'bridge'"
                >Bridge</button>
              </div>
              <div class="tab-content">
                <SignalInspector v-if="rightTab === 'signals'" @addToWaveform="handleAddToWaveform" />
                <BridgePanel v-else-if="rightTab === 'bridge'" />
              </div>
            </div>
          </Pane>
        </Splitpanes>
      </Pane>
    </Splitpanes>
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
}

.main-panes {
  flex: 1;
  min-height: 0;
}

.tabbed-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.tab-bar {
  display: flex;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.tab-btn {
  padding: 4px 12px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  border-radius: 0;
}

.tab-btn:hover {
  color: var(--text-primary);
  background: transparent;
}

.tab-btn.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  background: transparent;
}

.tab-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>
