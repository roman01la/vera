<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import type { ConsoleMessage } from '../stores/project'

const props = defineProps<{
  messages: ConsoleMessage[]
}>()

const scrollContainer = ref<HTMLDivElement>()

watch(() => props.messages.length, async () => {
  await nextTick()
  if (scrollContainer.value) {
    scrollContainer.value.scrollTop = scrollContainer.value.scrollHeight
  }
})
</script>

<template>
  <div class="panel">
    <div class="panel-header">Console</div>
    <div ref="scrollContainer" class="panel-body console-output">
      <div
        v-for="(msg, i) in messages"
        :key="i"
        class="console-line"
        :class="msg.type"
      >
        <span class="timestamp">{{ new Date(msg.timestamp).toLocaleTimeString() }}</span>
        <span class="text">{{ msg.text }}</span>
      </div>
      <div v-if="messages.length === 0" class="empty">No output</div>
    </div>
  </div>
</template>

<style scoped>
.console-output {
  font-size: 12px;
  line-height: 1.6;
}

.console-line {
  display: flex;
  gap: 8px;
  padding: 0 4px;
}

.console-line.warn {
  color: var(--warning);
}

.console-line.error {
  color: var(--error);
}

.timestamp {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.empty {
  color: var(--text-secondary);
  padding: 8px;
}
</style>
