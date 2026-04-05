import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { saveProject, loadProject } from '../lib/opfs'
import type { SignalMapping } from '../bridge/signal-protocol'
import type { BridgeStatus } from '../bridge/shpak-bridge'

export interface ConsoleMessage {
  type: 'info' | 'warn' | 'error'
  text: string
  timestamp: number
}

export interface Signal {
  name: string
  width: number
  value: string
  direction: 'input' | 'output' | 'internal'
}

export const useProjectStore = defineStore('project', () => {
  const files = ref<Map<string, string>>(new Map())
  const activeFile = ref<string | null>(null)
  const compileStatus = ref<'idle' | 'warming' | 'verilating' | 'compiling' | 'ready' | 'error'>('idle')
  const simStatus = ref<'stopped' | 'running' | 'paused'>('stopped')
  const cycleCount = ref(0)
  const consoleMessages = ref<ConsoleMessage[]>([])
  const signals = ref<Signal[]>([])
  const projectName = ref('default')
  const buildMode = ref<'debug' | 'release'>('debug')
  const threaded = ref(false)
  const bridgeStatus = ref<BridgeStatus>('disconnected')
  const bridgeMappings = ref<SignalMapping[]>([])
  const vcdData = ref('')

  const activeFileContent = computed(() => {
    if (!activeFile.value) return ''
    return files.value.get(activeFile.value) ?? ''
  })

  const fileList = computed(() => Array.from(files.value.keys()))

  function setFileContent(filename: string, content: string) {
    files.value.set(filename, content)
    // Trigger reactivity by replacing the Map reference
    files.value = new Map(files.value)
  }

  function setActiveFile(filename: string) {
    activeFile.value = filename
  }

  function addFile(filename: string, content: string) {
    files.value.set(filename, content)
    files.value = new Map(files.value)
    activeFile.value = filename
  }

  function deleteFile(filename: string) {
    files.value.delete(filename)
    files.value = new Map(files.value)
    if (activeFile.value === filename) {
      const keys = Array.from(files.value.keys())
      activeFile.value = keys.length > 0 ? keys[0] : null
    }
  }

  function addConsoleMessage(type: ConsoleMessage['type'], text: string) {
    consoleMessages.value.push({ type, text, timestamp: Date.now() })
    // Cap at 500 messages to prevent unbounded memory growth
    if (consoleMessages.value.length > 500) {
      consoleMessages.value = consoleMessages.value.slice(-500)
    }
  }

  function clearConsole() {
    consoleMessages.value = []
  }

  function resetSimulation() {
    simStatus.value = 'stopped'
    cycleCount.value = 0
    signals.value = []
  }

  // ── OPFS auto-save (debounced) ──────────────────────────────────
  const debouncedSave = useDebounceFn(() => {
    saveProject(projectName.value, files.value).catch((err) => {
      console.warn('OPFS save failed:', err)
    })
  }, 500)

  // Watch files for changes and auto-save
  watch(files, () => {
    debouncedSave()
  }, { deep: true })

  async function loadFromOPFS(name?: string) {
    const pName = name ?? projectName.value
    const loaded = await loadProject(pName)
    if (loaded.size > 0) {
      files.value = loaded
      projectName.value = pName
      const keys = Array.from(loaded.keys())
      if (!activeFile.value || !loaded.has(activeFile.value)) {
        activeFile.value = keys[0] ?? null
      }
      return true
    }
    return false
  }

  return {
    files,
    activeFile,
    compileStatus,
    simStatus,
    cycleCount,
    consoleMessages,
    signals,
    projectName,
    buildMode,
    threaded,
    bridgeStatus,
    bridgeMappings,
    vcdData,
    activeFileContent,
    fileList,
    setFileContent,
    setActiveFile,
    addFile,
    deleteFile,
    addConsoleMessage,
    clearConsole,
    resetSimulation,
    loadFromOPFS,
  }
})
