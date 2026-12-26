<template>
  <div class="settings-page">
    <header class="settings-page__header">
      <div>
        <p class="eyebrow">Local preferences</p>
        <h1>Settings</h1>
        <p class="subhead">
          Privacy controls for conversation images exported from History. Everything stays on this device.
        </p>
      </div>
    </header>

    <section class="settings-panel" aria-labelledby="image-export-privacy-title">
      <header class="settings-panel__head">
        <div>
          <p class="eyebrow">图片导出设置</p>
          <h2 id="image-export-privacy-title">Image Export Privacy</h2>
          <p class="panel-note">Applied to copied, downloaded, single-message and selection PNG exports.</p>
        </div>
        <button type="button" class="ghost-btn" data-testid="reset-export-settings" @click="resetImageExportSettings()">
          <RotateCcw :size="14" aria-hidden="true" />
          Reset to defaults
        </button>
      </header>

      <div class="settings-group">
        <label class="settings-toggle">
          <input
            type="checkbox"
            data-testid="show-model-toggle"
            :checked="settings.showModel"
            @change="updateImageExportSettings({ showModel: ($event.target as HTMLInputElement).checked })"
          />
          <span class="settings-toggle__copy">
            <strong>Show model in exported images</strong>
            <small>Render the model name in the image header metadata.</small>
          </span>
        </label>

        <label class="settings-toggle">
          <input
            type="checkbox"
            data-testid="show-user-messages-toggle"
            :checked="settings.showUserMessages"
            @change="updateImageExportSettings({ showUserMessages: ($event.target as HTMLInputElement).checked })"
          />
          <span class="settings-toggle__copy">
            <strong>Show user prompts</strong>
            <small>
              When off, exports keep only assistant responses; user messages are skipped and prompt-derived header
              titles become “Assistant response”.
            </small>
          </span>
        </label>
      </div>

      <fieldset class="settings-fieldset">
        <legend>Path display mode</legend>
        <div class="settings-radios" role="radiogroup" aria-label="Path display mode">
          <label v-for="option in pathOptions" :key="option.value" class="settings-radio">
            <input
              type="radio"
              name="path-display-mode"
              :value="option.value"
              :checked="settings.pathDisplay === option.value"
              :data-testid="`path-display-${option.value}`"
              @change="updateImageExportSettings({ pathDisplay: option.value })"
            />
            <span class="settings-radio__copy">
              <strong>{{ option.label }}</strong>
              <small>{{ option.hint }}</small>
            </span>
          </label>
        </div>
      </fieldset>

      <div class="settings-preview" aria-label="Export privacy preview" data-testid="export-preview">
        <header>
          <span class="eyebrow">Live preview</span>
          <strong>What exported images will show</strong>
        </header>
        <dl>
          <div>
            <dt>Header title</dt>
            <dd>{{ previewTitle }}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd :data-hidden="!settings.showModel">{{ previewModel }}</dd>
          </div>
          <div>
            <dt>Working directory</dt>
            <dd class="mono" :data-hidden="settings.pathDisplay === 'hidden'">{{ previewCwd }}</dd>
          </div>
          <div>
            <dt>Message path</dt>
            <dd class="mono">{{ previewText }}</dd>
          </div>
        </dl>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { RotateCcw } from "@lucide/vue";
import {
  formatExportCwd,
  sanitizeExportPathText,
  useImageExportSettings,
  type PathDisplayMode,
} from "../utils/image-export-settings";

const { settings, updateImageExportSettings, resetImageExportSettings } = useImageExportSettings();

const pathOptions: { value: PathDisplayMode; label: string; hint: string }[] = [
  {
    value: "relative",
    label: "Relative path",
    hint: "Strip the working directory prefix and fold host home directories to ~/.",
  },
  {
    value: "absolute",
    label: "Absolute path",
    hint: "Keep the original absolute paths in the header and message text.",
  },
  {
    value: "hidden",
    label: "Hide paths",
    hint: "Hide the working directory and replace file paths in message text with [path].",
  },
];

const PREVIEW_CWD = "/Users/alex/workspace/project";
const PREVIEW_MESSAGE = "Opened /Users/alex/workspace/project/frontend/src/App.vue for review.";

const previewTitle = computed(() => (settings.showUserMessages ? "Fix export privacy leaks" : "Assistant response"));
const previewModel = computed(() => (settings.showModel ? "gpt-5-codex" : "Hidden"));
const previewCwd = computed(() => formatExportCwd(PREVIEW_CWD, settings.pathDisplay) || "Hidden");
const previewText = computed(() => sanitizeExportPathText(PREVIEW_MESSAGE, PREVIEW_CWD, settings.pathDisplay));
</script>

<style scoped>
.settings-page {
  max-width: 960px;
  margin: 0 auto;
  padding: 28px 22px 52px;
}
.settings-page__header {
  margin-bottom: 20px;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 25px;
}
h2 {
  font-size: 17px;
}
.eyebrow {
  margin-bottom: 4px;
  color: var(--fg-muted);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.subhead,
.panel-note,
.settings-toggle__copy small,
.settings-radio__copy small {
  color: var(--fg-muted);
}
.subhead {
  margin-top: 4px;
}
.settings-panel {
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.settings-panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.panel-note {
  margin-top: 4px;
  font-size: 13px;
}
.ghost-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  color: var(--fg);
  cursor: pointer;
  white-space: nowrap;
}
.ghost-btn:hover {
  border-color: var(--accent);
}
.settings-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.settings-toggle,
.settings-radio {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  cursor: pointer;
}
.settings-toggle input,
.settings-radio input {
  margin-top: 3px;
  accent-color: var(--accent);
}
.settings-toggle__copy,
.settings-radio__copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.settings-toggle__copy small,
.settings-radio__copy small {
  font-size: 12px;
  line-height: 1.45;
}
.settings-fieldset {
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.settings-fieldset legend {
  margin-bottom: 2px;
  font-size: 13px;
  font-weight: 650;
}
.settings-radios {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
}
.settings-preview {
  padding: 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 7px;
  background: var(--panel-2);
}
.settings-preview header {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 10px;
}
.settings-preview dl {
  display: grid;
  gap: 8px;
  margin: 0;
}
.settings-preview dl > div {
  display: grid;
  grid-template-columns: 130px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
}
.settings-preview dt {
  color: var(--fg-subtle);
  font-size: 12px;
}
.settings-preview dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.settings-preview dd[data-hidden="true"] {
  color: var(--fg-subtle);
  font-style: italic;
}
.mono {
  font-family: var(--mono);
  font-size: 12px;
}
@media (max-width: 640px) {
  .settings-preview dl > div {
    grid-template-columns: 1fr;
    gap: 2px;
  }
}
</style>
