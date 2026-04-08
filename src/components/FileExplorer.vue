<script setup lang="ts">
import { ref, computed } from 'vue'
import { useProjectStore } from '../stores/project'

const store = useProjectStore()

const showExampleMenu = ref(false)
const dragOver = ref(false)

const examples = [
  { name: 'counter.v', label: 'Counter (8-bit)' },
  { name: 'blinky.v', label: 'Blinky (LED)' },
  { name: 'uart_tx.v', label: 'UART TX' },
  { name: 'spi_master.v', label: 'SPI Master' },
  { name: 'pwm_generator.v', label: 'PWM Generator' },
  { name: 'multi_pipe.v', label: 'Multi Pipeline' },
  { name: 'picorv32_soc.v', label: 'PicoRV32 SoC' },
  { name: 'tpu_16x16.v', label: 'TPU 16x16' },
]

const fileList = computed(() => Array.from(store.files.keys()))

function selectFile(name: string) {
  store.setActiveFile(name)
}

function newFile() {
  const name = prompt('New file name (e.g. module.v):')
  if (!name) return
  const filename = name.endsWith('.v') || name.endsWith('.sv') ? name : name + '.v'
  if (store.files.has(filename)) {
    alert(`File "${filename}" already exists.`)
    return
  }
  store.addFile(filename, `module ${filename.replace(/\.\w+$/, '')} (\n  input wire clk,\n  input wire rst\n);\n\n  // TODO: add your logic here\n\nendmodule\n`)
}

function deleteFile(name: string) {
  if (!confirm(`Delete "${name}"?`)) return
  store.deleteFile(name)
}

async function loadExample(exampleName: string) {
  showExampleMenu.value = false
  try {
    const resp = await fetch(`/examples/${exampleName}`)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const content = await resp.text()
    store.addFile(exampleName, content)
    store.addConsoleMessage('info', `Loaded example: ${exampleName}`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    store.addConsoleMessage('error', `Failed to load example "${exampleName}": ${msg}`)
  }
}

function handleDragOver(e: DragEvent) {
  e.preventDefault()
  dragOver.value = true
}

function handleDragLeave() {
  dragOver.value = false
}

async function handleDrop(e: DragEvent) {
  e.preventDefault()
  dragOver.value = false
  const files = e.dataTransfer?.files
  if (!files) return

  for (const file of Array.from(files)) {
    if (file.name.endsWith('.v') || file.name.endsWith('.sv')) {
      const content = await file.text()
      store.addFile(file.name, content)
      store.addConsoleMessage('info', `Imported: ${file.name}`)
    } else {
      store.addConsoleMessage('warn', `Skipped "${file.name}" — only .v and .sv files are supported`)
    }
  }
}
</script>

<template>
  <div
    class="panel"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
    <div class="panel-header">
      Explorer
      <div class="header-actions">
        <button class="icon-btn" @click="newFile" title="New File">+</button>
        <div class="example-dropdown">
          <button
            class="icon-btn"
            @click="showExampleMenu = !showExampleMenu"
            title="Load Example"
          >
            Ex
          </button>
          <div v-if="showExampleMenu" class="dropdown-menu">
            <div
              v-for="ex in examples"
              :key="ex.name"
              class="dropdown-item"
              @click="loadExample(ex.name)"
            >
              {{ ex.label }}
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="panel-body file-list" :class="{ 'drag-over': dragOver }">
      <div
        v-for="file in fileList"
        :key="file"
        class="file-item"
        :class="{ active: file === store.activeFile }"
        @click="selectFile(file)"
      >
        <span class="file-icon">V</span>
        <span class="file-name">{{ file }}</span>
        <button
          class="delete-btn"
          @click.stop="deleteFile(file)"
          title="Delete file"
        >
          x
        </button>
      </div>
      <div v-if="fileList.length === 0" class="empty">
        No files — create one or drag .v files here
      </div>
      <div v-if="dragOver" class="drop-overlay">
        Drop .v files here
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
  gap: 2px;
}

.icon-btn {
  padding: 1px 5px;
  font-size: 10px;
  line-height: 1;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
}

.icon-btn:hover {
  background: var(--accent);
  color: #fff;
}

.example-dropdown {
  position: relative;
}

.dropdown-menu {
  position: absolute;
  top: 100%;
  right: 0;
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 2px;
  z-index: 100;
  min-width: 150px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
}

.dropdown-item {
  padding: 5px 10px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.dropdown-item:hover {
  background: var(--accent);
  color: #fff;
}

.file-list {
  padding: 4px 0;
  position: relative;
}

.file-list.drag-over {
  background: rgba(0, 122, 204, 0.1);
}

.file-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-item:hover {
  background: var(--bg-tertiary);
}

.file-item.active {
  background: var(--accent);
  color: #fff;
  font-weight: bold;
}

.file-icon {
  color: var(--success);
  font-size: 10px;
  font-weight: bold;
  flex-shrink: 0;
}

.file-item.active .file-icon {
  color: #fff;
}

.file-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
}

.delete-btn {
  opacity: 0;
  padding: 0 3px;
  font-size: 10px;
  line-height: 1;
  background: transparent;
  border: none;
  color: var(--error);
  cursor: pointer;
  flex-shrink: 0;
}

.file-item:hover .delete-btn {
  opacity: 1;
}

.file-item.active .delete-btn {
  color: #fff;
}

.drop-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 122, 204, 0.15);
  border: 2px dashed var(--accent);
  color: var(--accent);
  font-size: 12px;
  pointer-events: none;
}

.empty {
  padding: 12px;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
</style>
