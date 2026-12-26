<template>
  <div class="history-detail">
    <header class="hd-header">
      <router-link class="back-link" :to="{ path: '/history', query: route.query }">
        <ArrowLeft :size="16" /> History
      </router-link>
      <div class="hd-title">
        <div class="hd-title-text">
          <h1 :title="displayTitle">{{ displayTitle }}</h1>
          <span v-if="hasReadableTitle && meta?.thread_id" class="hd-thread mono" :title="meta.thread_id">
            {{ meta.thread_id.slice(0, 20) }}
          </span>
        </div>
        <AgentBadge v-if="meta?.agent" :agent="meta.agent" />
        <span v-if="meta" class="badge user-badge" :title="meta.source_uid != null ? `UID ${meta.source_uid}` : undefined">{{ sessionUserLabel(meta) }}</span>
        <span class="badge" data-tone="muted">read-only</span>
      </div>
      <div class="hd-meta">
        <span>{{ meta?.model || "model?" }}</span>
        <span>{{ meta?.turn_count ?? 0 }} turns</span>
        <span>{{ (meta?.total_tokens ?? 0).toLocaleString() }} tokens</span>
      </div>
    </header>

    <p v-if="meta?.cwd" class="hd-cwd mono">{{ meta.cwd }}</p>

    <div class="hd-controls">
      <div class="search">
        <Search :size="15" class="search-icon" />
        <input
          ref="searchInput"
          v-model="query"
          class="search-input"
          type="search"
          placeholder="Search this session… (/)"
          aria-label="Search this session"
        />
      </div>
      <div class="export" role="group" aria-label="Export whole session">
        <span class="export-label">Export</span>
        <button
          type="button"
          class="export-btn"
          :class="{ 'export-btn--active': imageSelectMode }"
          :aria-pressed="imageSelectMode"
          @click="toggleImageSelectMode"
        >
          <ImageIcon :size="13" /> Share image
        </button>
        <button class="export-btn" :disabled="exporting === 'text'" @click="exportAndCopy('text')">
          <Copy :size="13" /> Copy text
        </button>
        <button class="export-btn" :disabled="exporting === 'markdown'" @click="exportAndCopy('markdown')">
          <Copy :size="13" /> Copy Markdown
        </button>
        <button class="export-btn" :disabled="exporting === 'json'" @click="exportAndCopy('json')">
          <Copy :size="13" /> Copy JSON
        </button>
      </div>
    </div>
    <p v-if="exportNote" class="hd-note" role="status">{{ exportNote }}</p>

    <div v-if="query.trim()" class="search-results">
      <div class="search-status">
        <span v-if="searching">Searching…</span>
        <template v-else>
          <strong>{{ matches.length }}</strong>
          <span>match{{ matches.length === 1 ? "" : "es" }}</span>
          <span v-if="searchNote" class="muted">· {{ searchNote }}</span>
        </template>
      </div>
      <ul v-if="matches.length" class="match-list">
        <li v-for="(m, i) in matches" :key="`${m.kind}-${m.id}-${i}`">
          <button class="match" @click="gotoMatch(m)">
            <span class="badge" data-tone="muted">{{ m.kind }}</span>
            <span class="match-ref mono">{{ m.ref }}</span>
            <span class="match-snippet">{{ m.snippet }}</span>
          </button>
        </li>
      </ul>
      <div v-else-if="!searching" class="search-empty">
        No matches{{ searchError ? ` — ${searchError}` : "" }}
      </div>
    </div>

    <nav class="tabs" aria-label="History views">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="tab"
        :class="{ 'tab--active': tab === t.key }"
        @click="select(t.key)"
      >
        <component :is="t.icon" :size="16" /> {{ t.label }}
      </button>
    </nav>

    <section ref="tabBody" class="tab-body">
      <div v-if="loading" class="empty">Loading…</div>
      <div v-else-if="error" class="empty error">{{ error }}</div>

      <template v-else-if="tab === 'conversation'">
        <div v-if="messages.length" class="message-toolbar">
          <div class="message-filter" role="group" aria-label="Filter conversation messages">
            <span class="message-filter__label">Show</span>
            <button
              v-for="option in messageFilterOptions"
              :key="option.value"
              type="button"
              class="message-filter__option"
              :class="{ 'message-filter__option--active': messageFilter === option.value }"
              :aria-pressed="messageFilter === option.value"
              @click="setMessageFilter(option.value)"
            >
              {{ option.label }}
            </button>
          </div>
          <div class="message-toolbar__right">
            <button
              v-if="outlineItems.length"
              type="button"
              class="message-filter__option"
              :class="{ 'message-filter__option--active': outlineOpen }"
              :aria-pressed="outlineOpen"
              @click="outlineOpen = !outlineOpen"
            >
              Outline ({{ outlineItems.length }})
            </button>
            <span class="message-count">{{ visibleMessages.length }} / {{ messages.length }} messages</span>
          </div>
        </div>
        <ConversationOutline
          v-if="outlineOpen"
          :items="outlineItems"
          @jump="jumpToMessage"
          @close="outlineOpen = false"
        />
        <ConversationImageBar
          v-if="imageSelectMode"
          :selected-count="selectedVisibleCount"
          :width="imageWidth"
          :include-header="imageIncludeHeader"
          :busy="imageBusyAction !== '' || capturingMessageId !== null"
          :busy-action="imageBusyAction"
          @update:width="imageWidth = $event"
          @update:include-header="imageIncludeHeader = $event"
          @select-visible="selectAllVisibleMessages"
          @clear="clearSelectedMessages"
          @copy-png="exportSelectedAsImage('copy')"
          @download-png="exportSelectedAsImage('download')"
          @close="exitImageSelectMode"
        />
        <article
          v-for="m in visibleMessages"
          :id="`msg-${m.id}`"
          :key="`${sessionId}:${m.id}`"
          class="message"
          :class="{
            'message--reasoning': m.channel === 'reasoning',
            'message--selected': imageSelectMode && selectedMessageIds.has(m.id),
          }"
          :data-role="m.role"
        >
          <header>
            <label v-if="imageSelectMode" class="message-select">
              <input
                type="checkbox"
                :checked="selectedMessageIds.has(m.id)"
                :aria-label="`Select message #${m.sequence + 1}`"
                @change="toggleSelectMessage(m.id)"
              />
            </label>
            <strong class="role" :data-role="m.role">{{ m.role }}</strong>
            <span v-if="m.channel === 'reasoning'" class="badge" data-tone="muted">reasoning summary</span>
            <span class="msg-seq mono">#{{ m.sequence + 1 }}</span>
            <span v-if="m.timestamp" class="msg-time" :title="absoluteTime(m.timestamp)">
              {{ formatMessageTime(m.timestamp) }}
            </span>
            <div class="message-actions">
              <button
                v-if="imageSelectMode && m.role === 'user'"
                type="button"
                class="select-qa-btn"
                @click="selectQaTurn(m.id)"
              >
                Select Q&amp;A
              </button>
              <button
                type="button"
                class="copy copy-image-btn"
                :title="messageImageTitle(m.id)"
                :aria-label="messageImageAriaLabel(m.id)"
                :disabled="capturingMessageId !== null || imageBusyAction !== '' || selectionImageBusy"
                @mousedown.prevent
                @click="copyMessageAsImage(m)"
              >
                {{ messageImageLabel(m.id) }}
              </button>
              <button type="button" class="copy" @click="copyMessageText(m)">
                {{ copiedMessageId === m.id ? "Copied" : "Copy" }}
              </button>
            </div>
          </header>
          <ConversationMarkdown
            v-if="supportsMarkdown(m)"
            class="message-body"
            :class="[historyMarkdownStyles['markdown-body'], { 'reasoning-text': m.channel === 'reasoning' }]"
            :html="renderMessage(m)"
          />
          <pre v-else :class="{ 'reasoning-text': m.channel === 'reasoning' }" v-html="highlightPlainText(m.text)"></pre>
        </article>
        <div v-if="messages.length === 0" class="empty">No structured messages indexed.</div>
        <div v-else-if="visibleMessages.length === 0" class="empty">No messages match this filter.</div>
      </template>

      <template v-else-if="tab === 'activity'">
        <SessionWaterfall
          :spans="activitySpans"
          :error="activityError"
          @evidence-select="loadEvidence"
        />
        <section
          v-if="selectedEvidence"
          class="evidence-panel"
          aria-labelledby="evidence-title"
        >
          <header>
            <div>
              <h2 id="evidence-title">{{ selectedEvidence.category }}</h2>
              <span class="muted mono">
                {{ selectedEvidence.recorded_at ? absoluteTime(selectedEvidence.recorded_at) : "No timestamp" }}
              </span>
            </div>
            <div class="evidence-actions">
              <button class="copy" @click="copy(evidenceText)">Copy full evidence</button>
              <button class="copy" @click="selectedEvidence = null">Close</button>
            </div>
          </header>
          <p v-if="selectedEvidence.summary" class="evidence-summary">
            {{ selectedEvidence.summary }}
          </p>
          <pre>{{ evidenceText }}</pre>
        </section>
      </template>

      <template v-else-if="tab === 'timeline'">
        <div class="timeline-controls">
          <label class="toggle">
            <input v-model="onlyUnknown" type="checkbox" />
            Show only unknown
          </label>
          <span class="muted">{{ visibleEvents.length }} / {{ events.length }} events</span>
        </div>
        <article v-for="e in visibleEvents" :key="e.event_index" class="event">
          <div class="event-head">
            <span class="event-index mono">#{{ e.event_index }}</span>
            <strong>{{ e.normalized_type }}</strong>
            <span v-if="e.payload_type && e.payload_type !== e.normalized_type" class="muted mono event-payload">
              {{ e.payload_type }}
            </span>
            <span v-if="!e.is_known" class="badge" data-tone="warn">unknown</span>
            <span v-if="e.event_timestamp" class="muted event-time">{{ absoluteTime(e.event_timestamp) }}</span>
            <button class="copy" @click="copy(pretty(e.raw_json))">Copy JSON</button>
          </div>
          <details class="event-json">
            <summary>raw event</summary>
            <pre>{{ pretty(e.raw_json) }}</pre>
          </details>
        </article>
        <div v-if="events.length === 0" class="empty">No timeline events indexed.</div>
        <div v-else-if="visibleEvents.length === 0" class="empty">No unknown events — all recognized.</div>
      </template>

      <template v-else-if="tab === 'tools'">
        <article v-for="t in tools" :id="`tool-${t.id}`" :key="t.id" class="tool">
          <header>
            <strong>{{ t.tool_name }}</strong>
            <span v-if="t.is_mutating" class="badge" data-tone="warn">mutating</span>
            <span class="badge" :data-tone="t.status === 'completed' ? 'ok' : t.status === 'failed' ? 'danger' : 'muted'">
              {{ t.status }}
            </span>
            <span v-if="t.exit_code !== null && t.exit_code !== undefined" class="muted mono">exit {{ t.exit_code }}</span>
            <button class="copy" @click="copy(t.command_text || t.output_text || '')">Copy</button>
          </header>
          <pre v-if="t.command_text" class="tool-cmd">$ {{ t.command_text }}</pre>
          <pre v-if="t.output_text" class="tool-out">{{ t.output_text }}</pre>
        </article>
        <div v-if="tools.length === 0" class="empty">No tool calls indexed.</div>
      </template>

      <template v-else-if="tab === 'diff'">
        <article v-for="t in diffs" :key="t.id" class="tool">
          <header>
            <strong>{{ t.name }}</strong>
            <button class="copy" @click="copy(t.patch)">Copy patch</button>
          </header>
          <pre class="diff">{{ t.patch || "(no patch body)" }}</pre>
        </article>
        <div v-if="diffs.length === 0" class="empty">No file-mutating tool calls (patches) indexed.</div>
      </template>
    </section>
    <div
      v-if="selectionBubble"
      class="selection-bubble"
      role="toolbar"
      aria-label="Export selected text as image"
      data-testid="selection-bubble"
      :style="{ top: `${selectionBubble.top}px`, left: `${selectionBubble.left}px` }"
      @mousedown.prevent
    >
      <button
        type="button"
        class="selection-bubble__btn selection-bubble__btn--primary"
        :disabled="selectionImageBusy || imageBusyAction !== '' || capturingMessageId !== null"
        @mousedown.prevent
        @click="copySelectionAsImage('copy')"
      >
        <Copy :size="12" aria-hidden="true" /> Copy selection PNG
      </button>
      <button
        type="button"
        class="selection-bubble__btn"
        :disabled="selectionImageBusy || imageBusyAction !== '' || capturingMessageId !== null"
        @mousedown.prevent
        @click="copySelectionAsImage('download')"
      >
        <Download :size="12" aria-hidden="true" /> Download PNG
      </button>
    </div>
    <div class="live-controls">
      <span v-if="refreshFailed" class="live-status" role="status">更新失败，正在自动重试</span>
      <button v-if="hasNewContent" type="button" class="live-jump" @click="scrollToBoundary('bottom')">
        有新内容 · 查看最新
      </button>
    </div>
    <div class="scroll-controls" aria-label="Page navigation">
      <button type="button" class="scroll-control" aria-label="Scroll to top" title="Scroll to top" @click="scrollToBoundary('top', 'smooth')">
        <ArrowUp :size="17" aria-hidden="true" />
      </button>
      <button type="button" class="scroll-control" aria-label="Scroll to bottom" title="Scroll to bottom" @click="scrollToBoundary('bottom')">
        <ArrowDown :size="17" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from "vue";
import { useRoute } from "vue-router";
import {
  Activity,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  FileDiff,
  Image as ImageIcon,
  ListTree,
  MessagesSquare,
  Search,
  Wrench,
} from "@lucide/vue";
import {
  getHistory,
  sessionTitle,
  sessionUserLabel,
  getMessages,
  getEvents,
  getTools,
  exportSession,
  searchSession,
  type ExportFormat,
  type HistoryDetail,
  type HistoryMessage,
  type HistoryEvent,
  type HistoryTool,
  type SearchMatch,
} from "../api/history";
import {
  getInsightEvidence,
  getSessionTimeline,
  type ActivitySpan,
  type InsightEvidence,
} from "../api/insights";
import SessionWaterfall from "../components/SessionWaterfall.vue";
import AgentBadge from "../components/AgentBadge.vue";
import ConversationImageBar from "../components/ConversationImageBar.vue";
import ConversationOutline, { type OutlineItem } from "../components/ConversationOutline.vue";
import ConversationMarkdown from "../markdown/ConversationMarkdown";
import historyMarkdownStyles from "../markdown/history.module.css";
import { renderMarkdown } from "../markdown/render";
import { enhanceMermaidBlock } from "../markdown/mermaid";
import { enhanceCodeBlocks } from "../markdown/code-blocks";
import {
  buildSelectionMessageElements,
  copyPngBlob,
  downloadPngBlob,
  renderConversationImage,
  selectionIntersectsMessageBody,
  type ConversationImageMetadata,
} from "../markdown/conversation-image";
import { useImageExportSettings } from "../utils/image-export-settings";
import {
  createSessionMarkdownRenderer,
  type SessionMarkdownRenderer,
} from "../markdown/session";

const props = defineProps<{ id: string }>();
const route = useRoute();
const sessionId = computed(() => props.id);

type TabKey = "conversation" | "activity" | "timeline" | "tools" | "diff";
type DataKey = Exclude<TabKey, "diff">;
const tabs: { key: TabKey; label: string; icon: unknown }[] = [
  { key: "conversation", label: "Conversation", icon: MessagesSquare },
  { key: "activity", label: "Activity", icon: Activity },
  { key: "timeline", label: "Timeline", icon: ListTree },
  { key: "tools", label: "Tools", icon: Wrench },
  { key: "diff", label: "Diff", icon: FileDiff },
];

const tab = ref<TabKey>("conversation");
const loading = ref(false);
const error = ref("");
const meta = ref<HistoryDetail | null>(null);
const messages = shallowRef<HistoryMessage[]>([]);
const events = ref<HistoryEvent[]>([]);
const tools = ref<HistoryTool[]>([]);
const activitySpans = ref<ActivitySpan[]>([]);
const activityError = ref("");
const selectedEvidence = ref<InsightEvidence | null>(null);
const tabBody = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const diagramBlocks = new WeakSet<HTMLElement>();
const codeBlocks = new WeakMap<HTMLPreElement, HTMLDivElement>();
let followDiagramGrowth = false;
const hasNewContent = ref(false);
const refreshFailed = ref(false);
const outlineOpen = ref(false);
const copiedMessageId = ref<string | null>(null);
let copiedMessageTimer: ReturnType<typeof setTimeout> | undefined;
const imageSelectMode = ref(false);
const selectedMessageIds = ref<Set<string>>(new Set());
const imageWidth = ref(880);
const imageIncludeHeader = ref(true);
const imageBusyAction = ref<"" | "copy" | "download">("");
const capturingMessageId = ref<string | null>(null);
const messageImageState = ref<Record<string, "copied" | "saved" | "failed">>({});
const messageImageTimers = new Map<string, ReturnType<typeof setTimeout>>();
const selectionBubble = ref<{ top: number; left: number } | null>(null);
const selectionTargetMessageId = ref<string | null>(null);
const selectionImageBusy = ref(false);
let activeSelectionRange: Range | null = null;
const { settings: imageExportSettings } = useImageExportSettings();

const hasReadableTitle = computed(() => {
  if (!meta.value) return false;
  const candidate = meta.value.display_title || meta.value.ai_title;
  return Boolean(candidate && candidate.trim());
});

const displayTitle = computed(() => {
  if (meta.value && hasReadableTitle.value) {
    return sessionTitle({
      thread_id: meta.value.thread_id,
      ai_title: meta.value.ai_title ?? null,
      display_title: meta.value.display_title ?? null,
    });
  }
  return meta.value?.thread_id?.slice(0, 20) || sessionId.value.slice(0, 12);
});
const versions = new Map<DataKey, HistoryDetail["updated_at"]>();
const REFRESH_TIMEOUT_MS = 8000;
let observedMeta: HistoryDetail | null = null;
let sessionRequests = new AbortController();
let update: Promise<void> | undefined;
let checkPending = false;
let tabPending = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let cancelPoll: (() => void) | undefined;
const sessionRenderer = shallowRef<SessionMarkdownRenderer | null>(null);
const messageHtml = new WeakMap<HistoryMessage, {
  renderer: SessionMarkdownRenderer | null;
  term: string;
  html: string;
}>();
let rendererRequest = 0;
let unmounted = false;

watch(
  displayTitle,
  (title) => {
    if (!unmounted) document.title = `${title} — Agent Observatory`;
  },
  { immediate: true },
);

const evidenceText = computed(() => {
  const evidence = selectedEvidence.value;
  if (!evidence) return "";
  if (evidence.raw_text) return evidence.raw_text;
  return pretty(evidence.raw_json ?? evidence.metadata);
});

const onlyUnknown = ref(false);
const visibleEvents = computed(() => (onlyUnknown.value ? events.value.filter((e) => !e.is_known) : events.value));

type MessageFilter = "focused" | "all" | "user" | "assistant" | "reasoning";
const messageFilterOptions: { value: MessageFilter; label: string }[] = [
  { value: "focused", label: "Focused" },
  { value: "all", label: "All" },
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
  { value: "reasoning", label: "Reasoning summary" },
];
const messageFilter = ref<MessageFilter>("focused");
const visibleMessages = computed(() => {
  if (messageFilter.value === "all") return messages.value;
  if (messageFilter.value === "user") return messages.value.filter((message) => message.role === "user");
  if (messageFilter.value === "assistant") {
    return messages.value.filter((message) => message.role === "assistant" && message.channel !== "reasoning");
  }
  if (messageFilter.value === "reasoning") return messages.value.filter((message) => message.channel === "reasoning");
  return messages.value.filter(
    (message) =>
      message.channel !== "reasoning" &&
      message.role !== "system" &&
      message.role !== "developer"
  );
});

function setMessageFilter(filter: MessageFilter) {
  messageFilter.value = filter;
}

const outlineItems = computed<OutlineItem[]>(() =>
  messages.value
    .filter((message) => message.role === "user")
    .map((message) => {
      const firstLine = message.text.split("\n").map((line) => line.trim()).find(Boolean) ?? "(empty prompt)";
      return {
        id: message.id,
        preview: firstLine.length > 90 ? `${firstLine.slice(0, 90)}…` : firstLine,
        timeLabel: formatMessageTime(message.timestamp),
      };
    })
);

const selectedVisibleCount = computed(() =>
  visibleMessages.value.reduce((count, message) => count + (selectedMessageIds.value.has(message.id) ? 1 : 0), 0)
);

function toggleImageSelectMode() {
  if (imageSelectMode.value) {
    exitImageSelectMode();
    return;
  }
  if (tab.value !== "conversation") void select("conversation");
  imageSelectMode.value = true;
}

function exitImageSelectMode() {
  imageSelectMode.value = false;
  selectedMessageIds.value = new Set();
}

function toggleSelectMessage(id: string) {
  const next = new Set(selectedMessageIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedMessageIds.value = next;
}

function selectAllVisibleMessages() {
  selectedMessageIds.value = new Set(visibleMessages.value.map((message) => message.id));
}

function clearSelectedMessages() {
  selectedMessageIds.value = new Set();
}

function selectQaTurn(userMessageId: string) {
  const list = visibleMessages.value;
  const startIndex = list.findIndex((message) => message.id === userMessageId);
  if (startIndex < 0) return;
  const turnIds = [list[startIndex].id];
  for (let i = startIndex + 1; i < list.length; i += 1) {
    if (list[i].role === "user") break;
    turnIds.push(list[i].id);
  }
  const next = new Set(selectedMessageIds.value);
  const allSelected = turnIds.every((id) => next.has(id));
  for (const id of turnIds) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  selectedMessageIds.value = next;
}

function imageMetadata(): ConversationImageMetadata {
  return {
    title: displayTitle.value,
    agent: meta.value?.agent ?? null,
    model: meta.value?.model ?? null,
    cwd: meta.value?.cwd ?? null,
    threadId: meta.value?.thread_id ?? sessionId.value,
    timestamp: absoluteTime(meta.value?.updated_at ?? null) || null,
  };
}

function imageFilename(suffix: string): string {
  const base = `${meta.value?.agent || "session"}-${(meta.value?.thread_id || sessionId.value).slice(0, 16)}-${suffix}`;
  return `${base.replace(/[^a-zA-Z0-9._-]+/g, "-")}.png`;
}

function messageImageLabel(id: string): string {
  if (capturingMessageId.value === id) return "Copying…";
  const state = messageImageState.value[id];
  if (state === "copied") return "Copied";
  if (state === "saved") return "Saved PNG";
  if (state === "failed") return "Failed";
  return selectionTargetMessageId.value === id ? "Image (selection)" : "Image";
}

function messageImageTitle(id: string): string {
  return selectionTargetMessageId.value === id ? "Copy selection as PNG image" : "Copy message as PNG image";
}

function messageImageAriaLabel(id: string): string {
  return selectionTargetMessageId.value === id ? "Copy selection as image" : "Copy message as image";
}

function privacyOptions() {
  return {
    showModel: imageExportSettings.showModel,
    hideTitle: !imageExportSettings.showUserMessages,
    pathDisplay: imageExportSettings.pathDisplay,
    cwd: meta.value?.cwd ?? null,
  };
}

function userMessagesHiddenNote(filteredCount = 0): string {
  if (filteredCount > 0) {
    return `${filteredCount} user message${filteredCount === 1 ? "" : "s"} hidden by image export settings — enable Show user prompts in Settings (/settings)`;
  }
  return "User messages are hidden by image export settings — enable Show user prompts in Settings (/settings)";
}

function closestMessage(node: Node | null): HTMLElement | null {
  if (!node) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return element?.closest<HTMLElement>(".message") ?? null;
}

function messageIdFromElement(element: HTMLElement): string | null {
  return element.id.startsWith("msg-") ? element.id.slice(4) : null;
}

function currentMessageRange(): { range: Range; startMessage: HTMLElement; endMessage: HTMLElement } | null {
  const root = tabBody.value;
  if (!root || tab.value !== "conversation") return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !selection.toString().trim()) return null;
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const startMessage = closestMessage(range.startContainer);
  const endMessage = closestMessage(range.endContainer);
  if (!startMessage || !endMessage) return null;
  if (!root.contains(startMessage) || !root.contains(endMessage)) return null;
  // Only message bodies are captured, so header-only selections must not look like image selections.
  if (!selectionIntersectsMessageBody(range, root)) return null;
  return { range, startMessage, endMessage };
}

function hideSelectionBubble() {
  // Closing the bubble must not discard the live browser selection or its message target.
  selectionBubble.value = null;
}

function clearSelectionState() {
  selectionBubble.value = null;
  selectionTargetMessageId.value = null;
  activeSelectionRange = null;
}

function updateSelectionBubble() {
  const info = currentMessageRange();
  if (!info) {
    clearSelectionState();
    return;
  }
  activeSelectionRange = info.range.cloneRange();
  const rect = typeof info.range.getBoundingClientRect === "function"
    ? info.range.getBoundingClientRect()
    : { top: 0, left: 0, width: 0, height: 0 };
  selectionBubble.value = {
    top: Math.max(8, rect.top - 46),
    left: Math.max(12, Math.min(window.innerWidth - 12, rect.left + rect.width / 2)),
  };
  selectionTargetMessageId.value =
    info.startMessage === info.endMessage ? messageIdFromElement(info.startMessage) : null;
}

function activeSelectionRangeForExport(): Range | null {
  const live = currentMessageRange();
  if (live) return live.range;
  if (activeSelectionRange && tabBody.value?.contains(activeSelectionRange.startContainer)) {
    return activeSelectionRange.cloneRange();
  }
  return null;
}

function selectionForMessage(messageId: string): Range | null {
  if (selectionTargetMessageId.value !== messageId) return null;
  return activeSelectionRangeForExport();
}

function setMessageImageFeedback(id: string, state: "copied" | "saved" | "failed") {
  messageImageState.value = { ...messageImageState.value, [id]: state };
  const existing = messageImageTimers.get(id);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    const next = { ...messageImageState.value };
    delete next[id];
    messageImageState.value = next;
    messageImageTimers.delete(id);
  }, 2000);
  messageImageTimers.set(id, timer);
}

async function copyMessageAsImage(message: HistoryMessage) {
  if (capturingMessageId.value !== null || imageBusyAction.value !== "" || selectionImageBusy.value) return;
  const { signal } = sessionRequests;
  const range = selectionForMessage(message.id);
  const selected = range !== null;
  if (message.role === "user" && !imageExportSettings.showUserMessages) {
    flashNote(userMessagesHiddenNote());
    if (selected) hideSelectionBubble();
    return;
  }
  const element = document.getElementById(`msg-${message.id}`);
  if (!element) {
    flashNote("Message element is not available to capture");
    return;
  }
  capturingMessageId.value = message.id;
  try {
    const captured = range && tabBody.value
      ? buildSelectionMessageElements(range, tabBody.value, {
          showUserMessages: imageExportSettings.showUserMessages,
        })
      : [element];
    if (!captured.length) {
      flashNote("Selection does not include any exportable message text");
      return;
    }
    const rendered = await renderConversationImage(captured, {
      width: imageWidth.value,
      includeHeader: true,
      metadata: {
        ...imageMetadata(),
        timestamp: absoluteTime(message.timestamp) || imageMetadata().timestamp,
      },
      ...privacyOptions(),
    });
    if (signal.aborted || unmounted) return;
    try {
      await copyPngBlob(rendered.blob);
      if (signal.aborted || unmounted) return;
      setMessageImageFeedback(message.id, "copied");
      flashNote(
        selected
          ? `Copied selection as PNG (${rendered.width}×${rendered.height})`
          : `Copied message #${message.sequence + 1} as PNG (${rendered.width}×${rendered.height})`,
      );
    } catch {
      if (signal.aborted || unmounted) return;
      const filename = imageFilename(`msg-${message.sequence + 1}`);
      downloadPngBlob(rendered.blob, filename);
      setMessageImageFeedback(message.id, "saved");
      flashNote(`Image clipboard unavailable — downloaded ${filename}`);
    }
  } catch (cause) {
    if (signal.aborted || unmounted) return;
    setMessageImageFeedback(message.id, "failed");
    flashNote(cause instanceof Error ? cause.message : "Failed to render conversation image");
  } finally {
    if (!signal.aborted && !unmounted) {
      if (capturingMessageId.value === message.id) capturingMessageId.value = null;
      if (selected) hideSelectionBubble();
    }
  }
}

async function exportSelectedAsImage(action: "copy" | "download") {
  if (imageBusyAction.value !== "" || capturingMessageId.value !== null || selectionImageBusy.value) return;
  const { signal } = sessionRequests;
  const selected = visibleMessages.value.filter((message) => selectedMessageIds.value.has(message.id));
  const exportable = imageExportSettings.showUserMessages
    ? selected
    : selected.filter((message) => message.role !== "user");
  const hiddenUserCount = selected.length - exportable.length;
  const elements = exportable
    .map((message) => document.getElementById(`msg-${message.id}`))
    .filter((el): el is HTMLElement => el !== null);
  if (!elements.length) {
    flashNote(hiddenUserCount > 0 ? userMessagesHiddenNote(hiddenUserCount) : "Select at least one visible message first");
    return;
  }
  imageBusyAction.value = action;
  try {
    const rendered = await renderConversationImage(elements, {
      width: imageWidth.value,
      includeHeader: imageIncludeHeader.value,
      metadata: imageMetadata(),
      ...privacyOptions(),
    });
    if (signal.aborted || unmounted) return;
    const filename = imageFilename(`conversation-${elements.length}`);
    const filteredNote = hiddenUserCount > 0 ? ` · ${hiddenUserCount} user message${hiddenUserCount === 1 ? "" : "s"} filtered` : "";
    if (action === "download") {
      downloadPngBlob(rendered.blob, filename);
      flashNote(`Downloaded ${filename} (${rendered.width}×${rendered.height})${filteredNote}`);
      return;
    }
    try {
      await copyPngBlob(rendered.blob);
      if (signal.aborted || unmounted) return;
      flashNote(`Copied ${elements.length} message${elements.length === 1 ? "" : "s"} as PNG (${rendered.width}×${rendered.height})${filteredNote}`);
    } catch {
      if (signal.aborted || unmounted) return;
      downloadPngBlob(rendered.blob, filename);
      flashNote(`Image clipboard unavailable — downloaded ${filename}${filteredNote}`);
    }
  } catch (cause) {
    if (signal.aborted || unmounted) return;
    flashNote(cause instanceof Error ? cause.message : "Failed to render conversation image");
  } finally {
    if (!signal.aborted && !unmounted) imageBusyAction.value = "";
  }
}

async function copySelectionAsImage(action: "copy" | "download") {
  if (selectionImageBusy.value || imageBusyAction.value !== "" || capturingMessageId.value !== null) return;
  const { signal } = sessionRequests;
  const root = tabBody.value;
  const range = activeSelectionRangeForExport();
  if (!root || !range) {
    flashNote("Select some message text first");
    clearSelectionState();
    return;
  }
  if (!selectionIntersectsMessageBody(range, root)) {
    flashNote("Selection does not include any exportable message text");
    clearSelectionState();
    return;
  }
  const showUserMessages = imageExportSettings.showUserMessages;
  const elements = buildSelectionMessageElements(range, root, { showUserMessages });
  const allElements = showUserMessages
    ? elements
    : buildSelectionMessageElements(range, root, { showUserMessages: true });
  const hiddenUserCount = allElements.length - elements.length;
  if (!elements.length) {
    flashNote(
      hiddenUserCount > 0
        ? userMessagesHiddenNote(hiddenUserCount)
        : "Selection does not include any exportable message text",
    );
    hideSelectionBubble();
    return;
  }
  selectionImageBusy.value = true;
  try {
    const rendered = await renderConversationImage(elements, {
      width: imageWidth.value,
      includeHeader: imageIncludeHeader.value,
      metadata: imageMetadata(),
      ...privacyOptions(),
    });
    if (signal.aborted || unmounted) return;
    const filename = imageFilename(elements.length === 1 ? "selection" : `selection-${elements.length}`);
    const filteredNote = hiddenUserCount > 0 ? ` · ${hiddenUserCount} user message${hiddenUserCount === 1 ? "" : "s"} filtered` : "";
    if (action === "download") {
      downloadPngBlob(rendered.blob, filename);
      flashNote(`Downloaded ${filename} (${rendered.width}×${rendered.height})${filteredNote}`);
      return;
    }
    try {
      await copyPngBlob(rendered.blob);
      if (signal.aborted || unmounted) return;
      flashNote(`Copied selection as PNG (${rendered.width}×${rendered.height})${filteredNote}`);
    } catch {
      if (signal.aborted || unmounted) return;
      downloadPngBlob(rendered.blob, filename);
      flashNote(`Image clipboard unavailable — downloaded ${filename}${filteredNote}`);
    }
  } catch (cause) {
    if (signal.aborted || unmounted) return;
    flashNote(cause instanceof Error ? cause.message : "Failed to render conversation image");
  } finally {
    if (!signal.aborted && !unmounted) {
      selectionImageBusy.value = false;
      hideSelectionBubble();
    }
  }
}

async function copyMessageText(message: HistoryMessage) {
  const { signal } = sessionRequests;
  const ok = await copy(message.copy_text);
  if (signal.aborted || unmounted) return;
  if (!ok) {
    flashNote("Clipboard permission denied");
    return;
  }
  copiedMessageId.value = message.id;
  clearTimeout(copiedMessageTimer);
  copiedMessageTimer = setTimeout(() => {
    if (copiedMessageId.value === message.id) copiedMessageId.value = null;
  }, 1500);
}

function nearBottom() {
  const scrollingElement = document.scrollingElement ?? document.documentElement;
  return scrollingElement.scrollHeight - window.scrollY - (scrollingElement.clientHeight || window.innerHeight) <= 80;
}

function onPageScroll() {
  if (nearBottom()) {
    if (window.scrollY > 0) followDiagramGrowth = true;
    hasNewContent.value = false;
  } else {
    followDiagramGrowth = false;
  }
}

function scrollToBoundary(boundary: "top" | "bottom", behavior: ScrollBehavior = "auto") {
  followDiagramGrowth = boundary === "bottom";
  if (boundary === "bottom") hasNewContent.value = false;
  const scrollingElement = document.scrollingElement ?? document.documentElement;
  window.scrollTo({
    top: boundary === "top" ? 0 : scrollingElement.scrollHeight,
    behavior,
  });
}

const MESSAGE_BLOCKS = ".message-body :is(p, pre, h1, h2, h3, h4, h5, h6, li, tr, blockquote, hr, img, [data-mermaid]), .message > pre";

function blockKey(block: Element) {
  if (block.hasAttribute("data-mermaid")) return `diagram:${block.querySelector(".mermaid-source")?.textContent}`;
  return `${block.tagName}:${block.getAttribute("src") ?? block.textContent}`;
}

function captureMessageBlocks(row: Element) {
  const occurrences = new Map<string, number>();
  const anchors: { block: Element; key: string; occurrence: number; top: number }[] = [];
  for (const block of row.querySelectorAll(MESSAGE_BLOCKS)) {
    const rect = block.getBoundingClientRect();
    if (rect.top >= window.innerHeight) break;
    const key = blockKey(block);
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    if (rect.bottom > 0) anchors.push({ block, key, occurrence, top: rect.top });
  }
  return () => {
    if (!row.isConnected || !anchors.length) return undefined;
    let blocks: Element[] | undefined;
    for (const anchor of anchors) {
      const block = anchor.block.isConnected ? anchor.block :
        (blocks ??= [...row.querySelectorAll(MESSAGE_BLOCKS)]).filter(block => blockKey(block) === anchor.key)[anchor.occurrence];
      if (block) return block.getBoundingClientRect().top - anchor.top;
    }
    return undefined;
  };
}

function captureScroll({ announce = true, follow = true } = {}) {
  if (follow && nearBottom()) return () => scrollToBoundary("bottom");

  const scrollTop = window.scrollY;
  const anchors: { row: Element; top: number; blockOffset?: () => number | undefined }[] = [];
  for (const row of tabBody.value?.children ?? []) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= window.innerHeight) break;
    if (rect.bottom <= 0) continue;
    const blockOffset = row.matches(".message") ? captureMessageBlocks(row) : undefined;
    anchors.push({ row, top: rect.top, blockOffset });
  }

  return () => {
    const anchor = anchors.find(({ row }) => row.isConnected);
    const offset = anchor && (anchor.blockOffset?.() ?? anchor.row.getBoundingClientRect().top - anchor.top);
    const top = offset === undefined ? scrollTop : window.scrollY + offset;
    if (Math.abs(top - window.scrollY) >= 1) window.scrollTo({ top, behavior: "auto" });
    if (announce) hasNewContent.value = !nearBottom();
  };
}

function enhanceConversationBlocks() {
  const root = tabBody.value;
  if (tab.value !== "conversation" || !root) return;
  enhanceCodeBlocks(root, codeBlocks, copy);
  const { signal } = sessionRequests;
  const blocks = [...root.querySelectorAll<HTMLElement>("[data-mermaid]")]
    .filter((block) => !diagramBlocks.has(block))
    .map((block) => {
      const { top, bottom } = block.getBoundingClientRect();
      return { block, distance: Math.max(0, -bottom, top - window.innerHeight) };
    })
    .sort((a, b) => a.distance - b.distance);
  for (const { block } of blocks) {
    diagramBlocks.add(block);
    const isCurrent = () => !signal.aborted && tab.value === "conversation" && root.contains(block);
    void enhanceMermaidBlock(block, isCurrent, (update, follow) => {
      if (!isCurrent()) return;
      const restore = captureScroll({ announce: false, follow: follow && followDiagramGrowth });
      update();
      restore();
    });
  }
}

const MUTATING = new Set(["apply_patch", "exec_command"]);
const diffs = computed(() => tools.value
  .filter((tool) => tool.is_mutating || MUTATING.has(tool.tool_name) || MUTATING.has(tool.tool_kind))
  .map((tool) => ({ id: tool.id, name: tool.tool_name, patch: tool.command_text || tool.output_text || "" })));

// --- Whole-session export -------------------------------------------------
const exporting = ref<ExportFormat | "">("");
const exportNote = ref("");
let noteTimer: ReturnType<typeof setTimeout> | undefined;

const FORMAT_LABEL: Record<ExportFormat, string> = { text: "text", markdown: "Markdown", json: "JSON" };

async function exportAndCopy(format: ExportFormat) {
  const { signal } = sessionRequests;
  exporting.value = format;
  try {
    const result = await exportSession(sessionId.value, format, signal);
    if (signal.aborted) return;
    const copied = await copy(result.content);
    if (signal.aborted) return;
    if (copied) {
      flashNote(`Copied ${FORMAT_LABEL[format]} to clipboard`);
    } else {
      download(result.filename, result.content);
      flashNote(`Downloaded ${result.filename}`);
    }
  } catch (cause) {
    if (!signal.aborted) flashNote(cause instanceof Error ? cause.message : "Export failed");
  } finally {
    if (!signal.aborted) exporting.value = "";
  }
}

function flashNote(text: string) {
  exportNote.value = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => (exportNote.value = ""), 4000);
}

function download(filename: string, content: string) {
  try {
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename || "agent-session.txt";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch {
    /* download unavailable */
  }
}

// --- In-session search ----------------------------------------------------
const query = ref("");
const searching = ref(false);
const searchError = ref("");
const searchNote = ref("");
const matches = ref<SearchMatch[]>([]);
const activeMatchIndex = ref(-1);
const highlightTerm = ref("");
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchRequest = 0;

watch(query, (value) => {
  const request = ++searchRequest;
  clearTimeout(searchTimer);
  activeMatchIndex.value = -1;
  const term = value.trim();
  if (!term) {
    matches.value = [];
    searching.value = false;
    searchError.value = "";
    searchNote.value = "";
    highlightTerm.value = "";
    return;
  }
  searching.value = true;
  searchTimer = setTimeout(() => runSearch(term, request), 250);
});

async function runSearch(term: string, request: number) {
  const { signal } = sessionRequests;
  const current = () => !signal.aborted && request === searchRequest;
  searching.value = true;
  searchError.value = "";
  searchNote.value = "";
  try {
    const result = await searchSession(sessionId.value, term, signal);
    if (!current()) return;
    matches.value = result.matches;
    activeMatchIndex.value = -1;
    highlightTerm.value = term;
  } catch (cause) {
    if (!current()) return;
    // Graceful degradation: filter what we've already loaded client-side so
    // the box stays useful even before the server search endpoint is live.
    const local = localMatches(term);
    matches.value = local;
    activeMatchIndex.value = -1;
    highlightTerm.value = term;
    if (local.length) searchNote.value = "server search unavailable — showing local results";
    else searchError.value = cause instanceof Error ? cause.message : "Search failed";
  } finally {
    if (current()) searching.value = false;
  }
}

function localMatches(term: string): SearchMatch[] {
  const needle = term.toLowerCase();
  const out: SearchMatch[] = [];
  for (const m of messages.value) {
    if (m.text.toLowerCase().includes(needle)) {
      out.push({ kind: "message", id: m.id, ref: m.role, snippet: snippet(m.text, needle) });
    }
  }
  for (const t of tools.value) {
    const hay = `${t.command_text ?? ""} ${t.output_text ?? ""}`;
    if (hay.toLowerCase().includes(needle)) {
      out.push({ kind: "tool", id: t.id, ref: t.tool_name, snippet: snippet(hay, needle) });
    }
  }
  return out;
}

function snippet(text: string, needle: string): string {
  const at = text.toLowerCase().indexOf(needle);
  if (at < 0) return text.slice(0, 120);
  const start = Math.max(0, at - 40);
  return (start > 0 ? "…" : "") + text.slice(start, start + 120).replace(/\s+/g, " ").trim() + "…";
}

async function jumpToMessage(messageId: string) {
  const { signal } = sessionRequests;
  if (tab.value !== "conversation") await select("conversation");
  if (signal.aborted || tab.value !== "conversation") return;
  if (
    !visibleMessages.value.some((message) => message.id === messageId)
    && messages.value.some((message) => message.id === messageId)
  ) {
    messageFilter.value = "all";
  }
  await nextTick();
  if (signal.aborted || tab.value !== "conversation") return;
  const el = document.getElementById(`msg-${messageId}`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
  }
}

async function gotoMatch(match: SearchMatch) {
  const { signal } = sessionRequests;
  const matchIdx = matches.value.indexOf(match);
  if (matchIdx >= 0) activeMatchIndex.value = matchIdx;
  const target: TabKey = match.kind === "tool" ? "tools" : "conversation";
  if (tab.value !== target) await select(target);
  if (signal.aborted || tab.value !== target) return;
  if (
    target === "conversation"
    && !visibleMessages.value.some((message) => message.id === match.id)
    && messages.value.some((message) => message.id === match.id)
  ) {
    messageFilter.value = "all";
  }
  highlightTerm.value = query.value.trim();
  await nextTick();
  if (signal.aborted || tab.value !== target) return;
  const el = document.getElementById(`${match.kind === "tool" ? "tool" : "msg"}-${match.id}`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightPlainText(text: string): string {
  const escaped = escapeHtml(text);
  const term = highlightTerm.value.trim();
  if (!term) return escaped;
  const pattern = escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!pattern) return escaped;
  return escaped.replace(new RegExp(pattern, "gi"), (hit) => `<mark>${hit}</mark>`);
}

function supportsMarkdown(message: HistoryMessage): boolean {
  return message.role === "user" || message.role === "assistant";
}

function renderMessage(message: HistoryMessage): string {
  const renderer = sessionRenderer.value;
  const term = highlightTerm.value;
  const cached = messageHtml.get(message);
  if (cached && cached.renderer === renderer && cached.term === term) return cached.html;

  const source = message.channel === "reasoning"
    ? message.text
    : message.markdown_text || message.text;
  const html = renderer?.render(source, term) ?? renderMarkdown(source, term);
  messageHtml.set(message, { renderer, term, html });
  return html;
}

function loadSessionRenderer(): void {
  const request = ++rendererRequest;
  void createSessionMarkdownRenderer()
    .then((renderer) => {
      if (unmounted || request !== rendererRequest) {
        renderer.clearCache();
        return;
      }
      sessionRenderer.value = renderer;
    })
    .catch(() => {
      // The synchronous renderer remains available as the safe fallback.
    });
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function onBoundaryKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }

  if (event.key === "Escape") {
    if (document.fullscreenElement) return;
    if (document.activeElement === searchInput.value) {
      searchInput.value?.blur();
      return;
    }
    if (imageSelectMode.value) {
      exitImageSelectMode();
      return;
    }
    if (outlineOpen.value) {
      outlineOpen.value = false;
    }
    return;
  }

  if (isEditableTarget(event.target)) {
    return;
  }

  if (event.key === "/" && !event.shiftKey) {
    event.preventDefault();
    searchInput.value?.focus();
    searchInput.value?.select();
    return;
  }

  if ((event.key === "n" || event.key === "N") && matches.value.length > 0) {
    event.preventDefault();
    const total = matches.value.length;
    const step = event.key === "N" || event.shiftKey ? -1 : 1;
    const nextIndex = activeMatchIndex.value < 0
      ? (step > 0 ? 0 : total - 1)
      : (activeMatchIndex.value + step + total) % total;
    void gotoMatch(matches.value[nextIndex]);
    return;
  }

  if (event.shiftKey || (event.key !== "Home" && event.key !== "End")) {
    return;
  }

  event.preventDefault();
  scrollToBoundary(event.key === "Home" ? "top" : "bottom");
}

// --- Formatting -----------------------------------------------------------
function pretty(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function absoluteTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function formatMessageTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

async function copy(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

// --- Loading --------------------------------------------------------------
function dataKey(which: TabKey): DataKey {
  return which === "diff" ? "tools" : which;
}

function select(next: TabKey) {
  if (tab.value !== next) {
    tab.value = next;
    hasNewContent.value = false;
    loading.value = !versions.has(dataKey(next));
    error.value = "";
  }
  return queueUpdate();
}

function isSameMessage(left: HistoryMessage, right: HistoryMessage): boolean {
  return (
    left === right
    || (
      left.id === right.id
      && left.role === right.role
      && left.channel === right.channel
      && left.sequence === right.sequence
      && left.timestamp === right.timestamp
      && left.turn_id === right.turn_id
      && left.text === right.text
      && left.markdown_text === right.markdown_text
      && left.copy_text === right.copy_text
    )
  );
}

function isSameTool(left: HistoryTool, right: HistoryTool): boolean {
  if (left === right) return true;
  if (
    left.id !== right.id
    || left.call_id !== right.call_id
    || left.tool_name !== right.tool_name
    || left.tool_kind !== right.tool_kind
    || left.command_text !== right.command_text
    || left.output_text !== right.output_text
    || left.exit_code !== right.exit_code
    || left.status !== right.status
    || left.is_mutating !== right.is_mutating
    || left.started_at !== right.started_at
  ) {
    return false;
  }
  return left.arguments_json === right.arguments_json
    || JSON.stringify(left.arguments_json) === JSON.stringify(right.arguments_json);
}

function sameRows<Row>(before: Row[], after: Row[], equals?: (left: Row, right: Row) => boolean) {
  return before.length === after.length && after.every((row, index) =>
    row === before[index]
    || (equals ? equals(row, before[index]) : JSON.stringify(row) === JSON.stringify(before[index])));
}

function replaceRows<Row>(target: Ref<Row[]>, rows: Row[], equals?: (left: Row, right: Row) => boolean) {
  if (sameRows(target.value, rows, equals)) return false;
  target.value = rows;
  return true;
}

function replaceMessages(rows: HistoryMessage[]) {
  const previous = new Map(messages.value.map((message) => [message.id, message]));
  const next = rows.map((message) => {
    const existing = previous.get(message.id);
    return existing && isSameMessage(existing, message) ? existing : message;
  });
  if (next.length === messages.value.length && next.every((message, index) => message === messages.value[index])) return false;
  messages.value = next;
  return true;
}

async function readTab(key: DataKey, id: string, signal: AbortSignal): Promise<() => boolean> {
  switch (key) {
    case "conversation": {
      const result = await getMessages(id, signal);
      return () => replaceMessages(result.messages);
    }
    case "activity": {
      const result = await getSessionTimeline(id, signal);
      return () => replaceRows(activitySpans, result.spans);
    }
    case "timeline": {
      const result = await getEvents(id, signal);
      return () => replaceRows(events, result.events);
    }
    case "tools": {
      const result = await getTools(id, signal);
      return () => replaceRows(tools, result.tools, isSameTool);
    }
  }
}

async function refreshTab(id: string, sessionSignal: AbortSignal, check: boolean) {
  const request = new AbortController();
  let cancelled = false;
  const timeout = setTimeout(() => request.abort(new Error("Session update timed out")), REFRESH_TIMEOUT_MS);
  const cancel = () => {
    cancelled = true;
    clearTimeout(timeout);
    request.abort();
  };
  const { signal } = request;
  sessionSignal.addEventListener("abort", cancel, { once: true });
  if (check) cancelPoll = cancel;

  let which = tab.value;
  try {
    const latest = check || !observedMeta ? await getHistory(id, signal) : observedMeta;
    signal.throwIfAborted();
    observedMeta = latest;
    which = tab.value;
    const key = dataKey(which);
    const cached = versions.has(key);
    const stale = !cached || versions.get(key) !== latest.updated_at;
    const apply = stale ? await readTab(key, id, signal) : undefined;
    signal.throwIfAborted();

    const visibleTab = tab.value;
    const visibleUpdate = apply && cached && key === dataKey(visibleTab);
    const previousDiffs = visibleUpdate && visibleTab === "diff" ? diffs.value : undefined;
    const restoreScroll = visibleUpdate ? captureScroll() : undefined;
    if (!meta.value || meta.value.updated_at !== latest.updated_at) meta.value = latest;
    const changed = apply?.();
    versions.set(key, latest.updated_at);
    if (check || stale) refreshFailed.value = false;
    if (key === dataKey(tab.value)) {
      error.value = "";
      loading.value = false;
    }
    if (changed && restoreScroll && (!previousDiffs || !sameRows(previousDiffs, diffs.value))) {
      await nextTick();
      if (!signal.aborted && tab.value === visibleTab) restoreScroll();
    }
  } catch (cause) {
    if (cancelled) return;
    refreshFailed.value = true;
    const key = dataKey(which);
    if (key === dataKey(tab.value)) {
      if (!versions.has(key)) error.value = cause instanceof Error ? cause.message : "Failed to load session data";
      loading.value = false;
    }
  } finally {
    clearTimeout(timeout);
    sessionSignal.removeEventListener("abort", cancel);
    if (cancelPoll === cancel) cancelPoll = undefined;
  }
}

function queueUpdate(check = false) {
  if (check) checkPending = true;
  else tabPending = true;
  return update ??= drainUpdates(sessionId.value, sessionRequests.signal);
}

async function drainUpdates(id: string, signal: AbortSignal) {
  try {
    while (!signal.aborted && (checkPending || tabPending)) {
      const check = checkPending && !document.hidden;
      const load = tabPending;
      checkPending = tabPending = false;
      if (check || load) await refreshTab(id, signal, check);
    }
  } finally {
    if (!signal.aborted) update = undefined;
  }
}

function schedulePoll() {
  clearInterval(pollTimer);
  if (!document.hidden) {
    pollTimer = setInterval(() => {
      if (!document.hidden && !update) void queueUpdate(true);
    }, 2000);
  }
}

function onVisibilityChange() {
  schedulePoll();
  if (document.hidden) cancelPoll?.();
  else void queueUpdate(true);
}

async function loadEvidence(evidenceId: string) {
  const { signal } = sessionRequests;
  activityError.value = "";
  try {
    const evidence = await getInsightEvidence(evidenceId, signal);
    if (!signal.aborted) selectedEvidence.value = evidence;
  } catch (cause) {
    if (!signal.aborted) activityError.value = cause instanceof Error ? cause.message : "Failed to load evidence";
  }
}

onMounted(() => {
  window.addEventListener("keydown", onBoundaryKey);
  window.addEventListener("scroll", onPageScroll, { passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  document.addEventListener("selectionchange", updateSelectionBubble);
  document.addEventListener("mouseup", updateSelectionBubble);
  document.addEventListener("keyup", updateSelectionBubble);
  loadSessionRenderer();
  loading.value = true;
  void queueUpdate();
  schedulePoll();
});

onBeforeUnmount(() => {
  unmounted = true;
  sessionRequests.abort();
  clearInterval(pollTimer);
  clearTimeout(searchTimer);
  clearTimeout(noteTimer);
  clearTimeout(copiedMessageTimer);
  for (const timer of messageImageTimers.values()) clearTimeout(timer);
  messageImageTimers.clear();
  rendererRequest += 1;
  sessionRenderer.value?.clearCache();
  sessionRenderer.value = null;
  window.removeEventListener("keydown", onBoundaryKey);
  window.removeEventListener("scroll", onPageScroll);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  document.removeEventListener("selectionchange", updateSelectionBubble);
  document.removeEventListener("mouseup", updateSelectionBubble);
  document.removeEventListener("keyup", updateSelectionBubble);
});

watch([tab, tabBody, visibleMessages, loading, error, highlightTerm, sessionRenderer], enhanceConversationBlocks, { flush: "post" });

watch([tab, visibleMessages], () => {
  if (!currentMessageRange()) clearSelectionState();
});

watch(sessionId, () => {
  sessionRequests.abort();
  sessionRequests = new AbortController();
  update = undefined;
  checkPending = tabPending = false;
  clearTimeout(searchTimer);
  clearTimeout(noteTimer);
  clearTimeout(copiedMessageTimer);
  for (const timer of messageImageTimers.values()) clearTimeout(timer);
  messageImageTimers.clear();
  sessionRenderer.value?.clearCache();
  observedMeta = meta.value = null;
  messages.value = [];
  events.value = [];
  tools.value = [];
  activitySpans.value = [];
  selectedEvidence.value = null;
  activityError.value = "";
  versions.clear();
  tab.value = "conversation";
  loading.value = true;
  error.value = "";
  refreshFailed.value = false;
  hasNewContent.value = false;
  followDiagramGrowth = false;
  query.value = "";
  searching.value = false;
  searchError.value = "";
  searchNote.value = "";
  matches.value = [];
  activeMatchIndex.value = -1;
  highlightTerm.value = "";
  exporting.value = "";
  exportNote.value = "";
  onlyUnknown.value = false;
  messageFilter.value = "focused";
  outlineOpen.value = false;
  copiedMessageId.value = null;
  imageSelectMode.value = false;
  selectedMessageIds.value = new Set();
  imageBusyAction.value = "";
  capturingMessageId.value = null;
  messageImageState.value = {};
  selectionImageBusy.value = false;
  clearSelectionState();
  void queueUpdate();
  schedulePoll();
});
</script>

<style scoped>
.history-detail {
  max-width: 1000px;
  margin: 0 auto;
  padding: 24px 22px 48px;
}
.hd-header {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.back-link {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--fg-muted);
  text-decoration: none;
}
.hd-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}
.hd-title-text {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.hd-title h1 {
  margin: 0;
  font-size: 18px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.hd-thread {
  color: var(--fg-subtle);
  font-size: 11px;
}
.hd-meta {
  display: flex;
  gap: 14px;
  margin-left: auto;
  color: var(--fg-muted);
  font-size: 12px;
}
.hd-cwd {
  margin: 8px 0 0;
  color: var(--fg-muted);
  font-size: 12px;
}
.hd-controls {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin: 16px 0 0;
}
.search {
  position: relative;
  flex: 1 1 260px;
  min-width: 200px;
}
.search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--fg-muted);
  pointer-events: none;
}
.search-input {
  width: 100%;
  height: 34px;
  padding: 0 12px 0 32px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--fg);
  font-size: 13px;
}
.search-input:focus {
  outline: none;
  border-color: var(--accent);
}
.export {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.export-label {
  color: var(--fg-muted);
  font-size: 12px;
  margin-right: 2px;
}
.export-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--panel);
  color: var(--fg);
  cursor: pointer;
  font-size: 12px;
}
.export-btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.export-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.export-btn--active {
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
  background: var(--accent-weak);
  color: var(--accent-strong);
}
.hd-note {
  margin: 8px 0 0;
  color: var(--ok);
  font-size: 12px;
}
.search-results {
  margin: 12px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
}
.search-status {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--fg-muted);
  font-size: 12px;
}
.search-status strong {
  color: var(--fg);
}
.match-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: grid;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
}
.match {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: var(--panel-2);
  color: var(--fg);
  cursor: pointer;
  text-align: left;
  font-size: 12px;
}
.match:hover {
  border-color: var(--accent);
}
.match-ref {
  color: var(--accent);
  flex-shrink: 0;
}
.match-snippet {
  color: var(--fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-empty {
  margin-top: 8px;
  color: var(--fg-muted);
  font-size: 12px;
}
.tabs {
  display: flex;
  gap: 4px;
  max-width: 100%;
  margin: 18px 0 14px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  overflow-y: hidden;
}
.tab {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 13px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  font-size: 13px;
  white-space: nowrap;
}
.tab--active {
  color: var(--fg);
  border-bottom-color: var(--accent);
}
.tab-body {
  min-height: 200px;
}
.message-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-2);
}
.message-filter {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  overflow-x: auto;
}
.message-filter__label {
  margin-right: 5px;
  color: var(--fg-muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: .05em;
}
.message-filter__option {
  flex: 0 0 auto;
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}
.message-filter__option:hover {
  color: var(--fg);
  border-color: var(--border-strong);
}
.message-filter__option--active {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--accent-weak);
  color: var(--fg);
}
.message-toolbar__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.message-count {
  flex: 0 0 auto;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.scroll-controls {
  position: fixed;
  right: 22px;
  bottom: 22px;
  z-index: 20;
  display: grid;
  gap: 6px;
}
.scroll-control {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: color-mix(in srgb, var(--panel) 92%, transparent);
  color: var(--fg-muted);
  box-shadow: 0 6px 18px rgba(0, 0, 0, .28);
  cursor: pointer;
}
.scroll-control:hover {
  border-color: var(--accent);
  color: var(--fg);
}
.live-controls {
  position: fixed;
  right: 66px;
  bottom: 22px;
  z-index: 20;
  display: grid;
  justify-items: end;
  gap: 6px;
}
.live-status,
.live-jump {
  padding: 7px 11px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--panel);
  color: var(--fg-muted);
  font-size: 12px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, .28);
}
.live-jump {
  color: var(--accent);
  cursor: pointer;
}
.live-jump:hover {
  border-color: var(--accent);
}
.evidence-panel {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.evidence-panel > header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.evidence-panel h2 {
  margin: 0;
  font-size: 15px;
  letter-spacing: 0;
}
.evidence-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
}
.evidence-actions .copy {
  margin-left: 0;
}
.evidence-summary {
  margin: 12px 0 0;
  color: var(--fg-muted);
}
.evidence-panel pre {
  max-height: 520px;
  overflow: auto;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
}
.empty {
  padding: 50px 20px;
  text-align: center;
  color: var(--fg-muted);
}
.empty.error {
  color: var(--danger);
}
.message,
.tool {
  margin-bottom: 10px;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel);
}
.message--reasoning {
  background: transparent;
  border-style: dashed;
  border-color: var(--border);
}
.message--selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);
}
.message-select {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
.message-select input {
  accent-color: var(--accent);
}
.msg-seq,
.msg-time {
  color: var(--fg-subtle);
  font-size: 11px;
}
.message-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.message-actions .copy {
  margin-left: 0;
}
.select-qa-btn {
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
  border-radius: 4px;
  padding: 3px 8px;
  background: var(--accent-weak);
  color: var(--accent-strong);
  cursor: pointer;
  font-size: 11px;
}
.select-qa-btn:hover {
  border-color: var(--accent);
}
.message header,
.tool header,
.event-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.message header,
.tool header {
  justify-content: flex-start;
  color: var(--fg-muted);
  font-size: 12px;
}
.role {
  text-transform: capitalize;
}
.role[data-role="assistant"] {
  color: var(--accent);
}
.role[data-role="user"] {
  color: var(--ok);
}
.copy {
  margin-left: auto;
  border: 0;
  border-radius: 4px;
  padding: 4px 9px;
  background: var(--panel-2);
  color: var(--fg-muted);
  cursor: pointer;
  font-size: 12px;
}
.copy:hover {
  color: var(--fg);
}
pre {
  margin: 10px 0 0;
  padding: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font: 13px/1.6 var(--mono);
  color: var(--fg);
}
.message-body {
  margin-top: 10px;
  color: var(--fg);
  font-size: 14px;
  line-height: 1.68;
  overflow-wrap: anywhere;
}
.reasoning-text {
  color: var(--fg-muted);
  font-style: italic;
}
.tool-cmd {
  color: var(--accent);
}
.tool-out {
  color: var(--fg-muted);
  max-height: 320px;
  overflow: auto;
}
.diff {
  max-height: 480px;
  overflow: auto;
}
.timeline-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  color: var(--fg-muted);
  font-size: 12px;
}
.toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.event {
  margin-bottom: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  font-size: 13px;
}
.event-head {
  font-size: 13px;
}
.event-index {
  color: var(--fg-muted);
  font-size: 11px;
}
.event-payload {
  font-size: 11px;
}
.event-time {
  font-size: 11px;
}
.event-json {
  margin-top: 8px;
}
.event-json summary {
  cursor: pointer;
  color: var(--fg-muted);
  font-size: 12px;
}
.event-json pre {
  margin-top: 8px;
  max-height: 320px;
  overflow: auto;
  color: var(--fg-muted);
  font-size: 12px;
}
.muted {
  color: var(--fg-muted);
}
mark {
  background: var(--warn-weak);
  color: var(--warn);
  border-radius: 2px;
  padding: 0 1px;
}
@media (max-width: 640px) {
  .message-toolbar {
    align-items: stretch;
    flex-direction: column;
  }
  .message-count {
    align-self: flex-end;
  }
  .scroll-controls {
    right: 14px;
    bottom: 14px;
  }
  .live-controls {
    right: 58px;
    bottom: 14px;
  }
}
.flash {
  animation: flash 1.5s ease-out;
}
@keyframes flash {
  from {
    box-shadow: 0 0 0 2px var(--accent);
  }
  to {
    box-shadow: 0 0 0 2px transparent;
  }
}
.badge {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--panel-2);
  border: 1px solid var(--border);
  color: var(--fg-muted);
}
.badge[data-tone="ok"] {
  background: var(--ok-weak);
  color: var(--ok);
  border-color: transparent;
}
.badge[data-tone="warn"] {
  background: var(--warn-weak);
  color: var(--warn);
  border-color: transparent;
}
.badge[data-tone="danger"] {
  background: var(--danger-weak);
  color: var(--danger);
  border-color: transparent;
}
.selection-bubble {
  position: fixed;
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--panel) 95%, var(--accent));
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
  transform: translateX(-50%);
  white-space: nowrap;
}
.selection-bubble__btn {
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
.selection-bubble__btn:hover:not(:disabled) {
  border-color: var(--accent);
}
.selection-bubble__btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.selection-bubble__btn--primary {
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
  background: var(--accent-weak);
  color: var(--accent-strong);
  font-weight: 600;
}
</style>
