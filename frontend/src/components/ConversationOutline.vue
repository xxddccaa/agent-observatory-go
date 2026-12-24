<template>
  <aside class="outline-panel" aria-label="Conversation outline">
    <header class="outline-header">
      <strong>Prompts ({{ items.length }})</strong>
      <button type="button" class="outline-close" aria-label="Close outline" @click="$emit('close')">
        <X :size="14" aria-hidden="true" />
      </button>
    </header>
    <ol v-if="items.length" class="outline-list">
      <li v-for="(item, index) in items" :key="item.id">
        <button type="button" class="outline-item" @click="$emit('jump', item.id)">
          <span class="outline-index mono">#{{ index + 1 }}</span>
          <span class="outline-preview">{{ item.preview }}</span>
          <span v-if="item.timeLabel" class="outline-time">{{ item.timeLabel }}</span>
        </button>
      </li>
    </ol>
    <p v-else class="outline-empty">No user prompts in this session.</p>
  </aside>
</template>

<script setup lang="ts">
import { X } from "@lucide/vue";

export interface OutlineItem {
  id: string;
  preview: string;
  timeLabel: string;
}

defineProps<{
  items: OutlineItem[];
}>();

defineEmits<{
  (e: "jump", id: string): void;
  (e: "close"): void;
}>();
</script>

<style scoped>
.outline-panel {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
}
.outline-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--fg-muted);
}
.outline-header strong {
  color: var(--fg);
}
.outline-close {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.outline-close:hover {
  background: var(--panel-2);
  color: var(--fg);
}
.outline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
}
.outline-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: var(--panel-2);
  color: var(--fg);
  text-align: left;
  font-size: 12px;
  cursor: pointer;
}
.outline-item:hover {
  border-color: var(--accent);
}
.outline-index {
  flex: 0 0 auto;
  color: var(--ok);
  font-size: 11px;
}
.outline-preview {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outline-time {
  flex: 0 0 auto;
  color: var(--fg-subtle);
  font-size: 11px;
}
.outline-empty {
  margin: 0;
  color: var(--fg-muted);
  font-size: 12px;
}
</style>
