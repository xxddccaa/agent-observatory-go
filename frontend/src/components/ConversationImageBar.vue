<template>
  <div class="image-bar" role="region" aria-label="Conversation image export">
    <div class="image-bar__left">
      <strong class="image-bar__count">{{ selectedCount }} selected</strong>
      <button type="button" class="image-bar__btn" :disabled="busy" @click="$emit('select-visible')">
        Select visible
      </button>
      <button type="button" class="image-bar__btn" :disabled="selectedCount === 0 || busy" @click="$emit('clear')">
        Clear
      </button>
      <span class="image-bar__privacy" :title="privacySummary" data-testid="privacy-status">
        <span class="image-bar__privacy-pill" :data-on="settings.showModel">
          {{ settings.showModel ? "Model shown" : "Model hidden" }}
        </span>
        <span class="image-bar__privacy-pill" :data-on="settings.showUserMessages">
          {{ settings.showUserMessages ? "Prompts shown" : "Prompts hidden" }}
        </span>
        <span class="image-bar__privacy-pill" :data-on="settings.pathDisplay !== 'absolute'">
          Paths {{ pathDisplayLabel }}
        </span>
      </span>
      <router-link class="image-bar__settings-link" to="/settings">
        <SettingsIcon :size="13" aria-hidden="true" />
        Privacy settings
      </router-link>
    </div>
    <div class="image-bar__right">
      <label class="image-bar__opt">
        <span>Width</span>
        <select
          :value="width"
          :disabled="busy"
          aria-label="Image width"
          @change="$emit('update:width', Number(($event.target as HTMLSelectElement).value))"
        >
          <option :value="720">720px</option>
          <option :value="880">880px</option>
          <option :value="1080">1080px</option>
        </select>
      </label>
      <label class="image-bar__check">
        <input
          type="checkbox"
          :checked="includeHeader"
          :disabled="busy"
          @change="$emit('update:includeHeader', ($event.target as HTMLInputElement).checked)"
        />
        <span>Header</span>
      </label>
      <button
        type="button"
        class="image-bar__btn image-bar__btn--primary"
        :disabled="selectedCount === 0 || busy"
        @click="$emit('copy-png')"
      >
        <Copy :size="13" aria-hidden="true" />
        {{ busyAction === "copy" ? "Rendering…" : "Copy PNG" }}
      </button>
      <button
        type="button"
        class="image-bar__btn"
        :disabled="selectedCount === 0 || busy"
        @click="$emit('download-png')"
      >
        <Download :size="13" aria-hidden="true" />
        {{ busyAction === "download" ? "Saving…" : "Download PNG" }}
      </button>
      <button type="button" class="image-bar__btn" :disabled="busy" @click="$emit('close')">
        <X :size="13" aria-hidden="true" /> Done
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { Copy, Download, Settings as SettingsIcon, X } from "@lucide/vue";
import { useImageExportSettings } from "../utils/image-export-settings";

const { settings } = useImageExportSettings();

const pathDisplayLabel = computed(() => settings.pathDisplay);
const privacySummary = computed(
  () =>
    `Model: ${settings.showModel ? "shown" : "hidden"} · User prompts: ${
      settings.showUserMessages ? "shown" : "hidden"
    } · Paths: ${settings.pathDisplay}`,
);

defineProps<{
  selectedCount: number;
  width: number;
  includeHeader: boolean;
  busy: boolean;
  busyAction: "" | "copy" | "download";
}>();

defineEmits<{
  (e: "select-visible"): void;
  (e: "clear"): void;
  (e: "update:width", value: number): void;
  (e: "update:includeHeader", value: boolean): void;
  (e: "copy-png"): void;
  (e: "download-png"): void;
  (e: "close"): void;
}>();
</script>

<style scoped>
.image-bar {
  position: sticky;
  top: 8px;
  z-index: 15;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin: 0 0 12px;
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--panel) 95%, var(--accent));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
  font-size: 12px;
}
.image-bar__left,
.image-bar__right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}
.image-bar__count {
  color: var(--fg);
  font-variant-numeric: tabular-nums;
}
.image-bar__opt,
.image-bar__check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--fg-muted);
}
.image-bar__opt select {
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 6px;
  background: var(--panel);
  color: var(--fg);
}
.image-bar__check input {
  accent-color: var(--accent);
}
.image-bar__btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--panel);
  color: var(--fg);
  cursor: pointer;
  font-size: 12px;
}
.image-bar__btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.image-bar__btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.image-bar__btn--primary {
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
  background: var(--accent-weak);
  color: var(--accent-strong);
  font-weight: 600;
}
.image-bar__privacy {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.image-bar__privacy-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--fg-muted);
  font-size: 11px;
  white-space: nowrap;
}
.image-bar__privacy-pill[data-on="true"] {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  color: var(--accent-strong);
}
.image-bar__settings-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
  border-radius: 999px;
  background: var(--accent-weak);
  color: var(--accent-strong);
  font-size: 11px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.image-bar__settings-link:hover {
  border-color: var(--accent);
}
</style>
