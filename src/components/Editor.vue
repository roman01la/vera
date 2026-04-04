<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import loader from '@monaco-editor/loader'
import type * as Monaco from 'monaco-editor'
import { useProjectStore } from '../stores/project'

const store = useProjectStore()
const editorContainer = ref<HTMLDivElement>()
let editor: Monaco.editor.IStandaloneCodeEditor | null = null
let isSettingValue = false

const COUNTER_V = `module counter (
  input wire clk,
  input wire rst,
  output reg [7:0] count
);
  always @(posedge clk) begin
    if (rst)
      count <= 8'b0;
    else
      count <= count + 1;
  end
endmodule
`

onMounted(async () => {
  // Try loading project from OPFS first; fall back to default file
  if (store.files.size === 0) {
    const loaded = await store.loadFromOPFS().catch(() => false)
    if (!loaded || store.files.size === 0) {
      store.setFileContent('counter.v', COUNTER_V)
      store.setActiveFile('counter.v')
    }
  }

  const m = await loader.init()

  // Register a basic Verilog monarch tokenizer
  m.languages.register({ id: 'systemverilog' })
  m.languages.setMonarchTokensProvider('systemverilog', {
    keywords: [
      'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg',
      'always', 'assign', 'begin', 'end', 'if', 'else', 'case', 'endcase',
      'for', 'while', 'posedge', 'negedge', 'parameter', 'localparam',
      'integer', 'real', 'time', 'initial', 'fork', 'join', 'task',
      'endtask', 'function', 'endfunction', 'generate', 'endgenerate',
    ],
    operators: ['=', '<=', '>=', '==', '!=', '===', '!==', '+', '-', '*', '/', '%', '&', '|', '^', '~', '<<', '>>', '?', ':'],
    tokenizer: {
      root: [
        [/\/\/.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],
        [/[a-zA-Z_]\w*/, {
          cases: {
            '@keywords': 'keyword',
            '@default': 'identifier',
          },
        }],
        [/\d+'[bBoOdDhH][0-9a-fA-FxXzZ_]+/, 'number'],
        [/\d+/, 'number'],
        [/"[^"]*"/, 'string'],
        [/`\w+/, 'annotation'],
        [/[{}()\[\]]/, 'delimiter.bracket'],
        [/[;,.]/, 'delimiter'],
      ],
      comment: [
        [/[^/*]+/, 'comment'],
        [/\*\//, 'comment', '@pop'],
        [/[/*]/, 'comment'],
      ],
    },
  } as Monaco.languages.IMonarchLanguage)

  if (!editorContainer.value) return

  const ed = m.editor.create(editorContainer.value, {
    value: store.activeFileContent,
    language: 'systemverilog',
    theme: 'vs-dark',
    fontSize: 13,
    fontFamily: "'Cascadia Code', 'Fira Code', Consolas, monospace",
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    tabSize: 2,
  })
  editor = ed

  ed.onDidChangeModelContent(() => {
    if (store.activeFile && !isSettingValue) {
      store.setFileContent(store.activeFile, ed.getValue())
    }
  })
})

watch(() => store.activeFile, () => {
  if (editor && store.activeFile) {
    const content = store.files.get(store.activeFile) ?? ''
    if (editor.getValue() !== content) {
      isSettingValue = true
      editor.setValue(content)
      isSettingValue = false
    }
  }
})

onBeforeUnmount(() => {
  editor?.dispose()
})
</script>

<template>
  <div class="panel">
    <div class="panel-header">
      Editor{{ store.activeFile ? ` - ${store.activeFile}` : '' }}
    </div>
    <div ref="editorContainer" class="editor-container"></div>
  </div>
</template>

<style scoped>
.editor-container {
  flex: 1;
  min-height: 0;
}
</style>
