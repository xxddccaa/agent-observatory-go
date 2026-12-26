import { createApp, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../markdown/render";
import type {
  SessionMarkdownRenderer,
} from "../markdown/session";
import {
  resetImageExportSettings,
  updateImageExportSettings,
} from "../utils/image-export-settings";

const historyApi = vi.hoisted(() => ({
  getHistory: vi.fn(),
  getMessages: vi.fn(),
  getEvents: vi.fn(),
  getTools: vi.fn(),
  exportSession: vi.fn(),
  searchSession: vi.fn(),
}));
const insightsApi = vi.hoisted(() => ({
  getInsightEvidence: vi.fn(),
  getSessionTimeline: vi.fn(),
}));
const sessionMarkdown = vi.hoisted(() => ({
  createSessionMarkdownRenderer: vi.fn(),
}));
const drawMermaidSvg = vi.hoisted(() => vi.fn());
vi.mock("../markdown/mermaid-frame-client", () => ({ drawMermaidSvg }));

vi.mock("../api/history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/history")>();
  return { ...actual, ...historyApi };
});
vi.mock("../api/insights", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/insights")>();
  return { ...actual, ...insightsApi };
});
vi.mock("../markdown/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../markdown/session")>();
  return { ...actual, ...sessionMarkdown };
});

import HistoryDetail from "../views/HistoryDetail.vue";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function message(overrides: Record<string, unknown>) {
  return {
    id: "message-1",
    role: "assistant",
    channel: "final",
    text: "",
    markdown_text: "",
    copy_text: "",
    sequence: 0,
    timestamp: "2026-08-27T10:00:00Z",
    turn_id: "turn-1",
    ...overrides,
  };
}

async function flush() {
  await Promise.resolve();
  await nextTick();
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise((resolve) => window.setTimeout(resolve, 0));
  await nextTick();
}

async function mountDetail() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/history", component: { template: "<div />" } },
      {
        path: "/history/:id",
        name: "history-detail",
        component: HistoryDetail,
        props: true,
      },
      { path: "/settings", name: "settings", component: { template: "<div />" } },
    ],
  });
  await router.push("/history/session-1");
  await router.isReady();
  const app = createApp({ template: "<router-view />" });
  app.use(router);
  app.mount(root);
  await flush();
  return { app, root, router };
}

function asyncRenderer(htmlMarker = "data-session-rendered"): SessionMarkdownRenderer & {
  clearCache: ReturnType<typeof vi.fn>;
} {
  return {
    render: (source, highlightTerm) =>
      `<div ${htmlMarker}="true">${renderMarkdown(source, highlightTerm)}</div>`,
    clearCache: vi.fn(),
  };
}

beforeEach(() => {
  historyApi.getHistory.mockReset();
  historyApi.getMessages.mockReset();
  sessionMarkdown.createSessionMarkdownRenderer.mockReset();
  historyApi.getHistory.mockResolvedValue({
    id: "session-1",
    thread_id: "session-1",
    rollout_path: "/tmp/rollout.jsonl",
    cwd: "/workspace/demo",
    model: "e2e-model",
    turn_count: 1,
    total_tokens: 10,
    is_ongoing: false,
    updated_at: "v1",
  });
  historyApi.getMessages.mockResolvedValue({
    messages: [
      message({
        id: "user-1",
        role: "user",
        text: "Give me **colored** Markdown",
        markdown_text: "Give me **colored** Markdown",
      }),
      message({
        id: "assistant-1",
        role: "assistant",
        sequence: 1,
        text: "## Rich result\n\n- one\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```javascript\nconst answer = \"yes\";\n```\n\n<script>alert(1)</script>",
        markdown_text: "## Rich result\n\n- one\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```javascript\nconst answer = \"yes\";\n```\n\n<script>alert(1)</script>",
      }),
    ],
  });
});

describe("live session detail", () => {
  let height: number;
  let scrollTop: number;
  let hidden: boolean;
  let mounted: Awaited<ReturnType<typeof mountDetail>> | undefined;

  function revision(updated_at: string) {
    historyApi.getHistory.mockResolvedValue({ id: "session-1", thread_id: "session-1", updated_at });
  }

  function buttons() {
    return [...mounted!.root.querySelectorAll<HTMLButtonElement>("button")];
  }

  function click(label: string) {
    buttons().find((button) => button.textContent?.trim() === label || button.ariaLabel === label)!.click();
  }

  async function poll() {
    await vi.advanceTimersByTimeAsync(2000);
    await nextTick();
  }

  function pendingUntilAbort(signal: AbortSignal) {
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    historyApi.getTools.mockReset();
    historyApi.searchSession.mockReset();
    height = 2000;
    scrollTop = 1200;
    hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const pageHeight = () => height + (mounted?.root.querySelector("#msg-assistant-2, #tool-tool-2") ? 600 : 0);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(pageHeight);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(768);
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrollTop);
    vi.spyOn(window, "scrollTo").mockImplementation((options) => {
      const position = (options as ScrollToOptions).top ?? 0;
      scrollTop = Math.min(position, pageHeight() - 768);
    });
  });

  afterEach(() => {
    mounted?.app.unmount();
    mounted = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("defaults to the diagram, toggles source and exposes fullscreen when supported", async () => {
    const source = "```mermaid\nsequenceDiagram\nA->>B: controls\n```";
    drawMermaidSvg.mockResolvedValue('<svg viewBox="0 0 1200 220"><title>Controls</title></svg>');
    const fullscreen = vi.fn().mockResolvedValue(undefined);
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "diagram-controls", text: source })] });
    Object.defineProperty(document, "fullscreenEnabled", { value: true, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { value: fullscreen, configurable: true });
    try {
      mounted = await mountDetail();
      const fallback = mounted.root.querySelector<HTMLPreElement>(".mermaid-source")!;
      const copy = [...mounted.root.querySelectorAll<HTMLButtonElement>(".mermaid-toolbar button")]
        .find((button) => button.textContent === "Copy image")!;
      expect(fallback.hidden).toBe(true);
      expect(copy.hidden).toBe(false);
      expect(mounted.root.querySelector(".mermaid-canvas img")?.getAttribute("width")).toBe("1200");
      click("Source");
      expect(fallback.hidden).toBe(false);
      expect(copy.hidden).toBe(true);
      expect(fallback.textContent).toContain("A->>B: controls");
      click("Diagram");
      expect(fallback.hidden).toBe(true);
      click("Fullscreen");
      expect(fullscreen).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(document, "fullscreenEnabled");
      Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
    }
  });

  it("copies the diagram image and reports progress, success, failure and retry", async () => {
    drawMermaidSvg.mockResolvedValue('<svg viewBox="0 0 1200 220"><title>Copy</title></svg>');
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "diagram-copy", text: "```mermaid\nflowchart LR\nA-->B\n```" })] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(new Blob(["png"], { type: "image/png" })));
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly types: Record<string, Blob>) {}
    });
    let finishCopy!: () => void;
    const write = vi.fn().mockReturnValueOnce(new Promise<void>((resolve) => { finishCopy = resolve; })).mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    try {
      mounted = await mountDetail();
      const viewport = mounted.root.querySelector<HTMLElement>(".mermaid-canvas")!;
      Object.defineProperty(viewport, "clientWidth", { value: 640 });
      Object.defineProperties(viewport.querySelector("img")!, {
        complete: { value: true }, naturalWidth: { value: 1200 },
      });
      const copy = [...mounted.root.querySelectorAll<HTMLButtonElement>(".mermaid-toolbar button")]
        .find((button) => button.textContent === "Copy image")!;
      const error = mounted.root.querySelector<HTMLParagraphElement>(".mermaid-copy-error")!;
      click("Copy image");
      await flush();
      expect(copy.textContent).toBe("Copying…");
      expect(copy.disabled).toBe(true);
      finishCopy();
      await flush();
      expect(copy.textContent).toBe("Copied");
      await vi.advanceTimersByTimeAsync(1800);
      expect(copy.textContent).toBe("Copy image");
      expect(copy.disabled).toBe(false);

      click("Copy image");
      await flush();
      expect(copy.textContent).toBe("Copy failed");
      expect(copy.disabled).toBe(false);
      expect(error.hidden).toBe(false);
      expect(error.textContent).toContain("clipboard permissions");
      click("Copy failed");
      await flush();
      expect(copy.textContent).toBe("Copied");
      expect(error.hidden).toBe(true);
      expect(write).toHaveBeenCalledTimes(3);
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps invalid source, reuses diagrams through search and ignores pending diagrams removed by filtering or navigation", async () => {
    const pending = deferred<string>();
    drawMermaidSvg.mockImplementation(async (source: string) => {
      if (source.includes("invalid example")) throw new Error("bad syntax");
      return pending.promise;
    });
    const invalid = "```mmd\ninvalid example\n```";
    const diagram = "```mmd\nsequenceDiagram\nA->>B: delayed example\n```";
    historyApi.getMessages.mockResolvedValue({ messages: [
      message({ id: "invalid", role: "user", text: invalid }),
      message({ id: "delayed", text: `Search entry\n\n${diagram}` }),
    ] });
    mounted = await mountDetail();
    expect(mounted.root.querySelector("#msg-invalid .mermaid-error")?.textContent).toContain("Showing source");
    expect(mounted.root.querySelector<HTMLPreElement>("#msg-invalid .mermaid-source")?.hidden).toBe(false);
    const original = mounted.root.querySelector("#msg-delayed [data-mermaid]")!;
    historyApi.searchSession.mockResolvedValue({ matches: [] });
    const search = mounted.root.querySelector<HTMLInputElement>(".search-input")!;
    search.value = "Search";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250);
    const highlighted = mounted.root.querySelector("#msg-delayed [data-mermaid]")!;
    expect(highlighted).toBe(original);
    expect(mounted.root.querySelector("#msg-delayed mark")?.textContent).toBe("Search");
    click("User");
    await flush();
    expect(mounted.root.querySelector("#msg-delayed")).toBeNull();
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "new-session", text: "New session" })] });
    await mounted.router.push("/history/session-2");
    await flush();

    pending.resolve('<svg viewBox="0 0 400 300"><title>Stale diagram</title></svg>');
    await flush();
    expect(original.querySelector("img")).toBeNull();
    expect(highlighted.querySelector("img")).toBeNull();
    expect(mounted.root.querySelector(".mermaid-canvas")).toBeNull();
  });

  it("updates existing and new messages in place and follows within 80 px of the bottom", async () => {
    const renderer = asyncRenderer();
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(renderer);
    mounted = await mountDetail();
    const original = mounted.root.querySelector("#msg-assistant-1");
    expect(window.scrollTo).not.toHaveBeenCalled();
    await poll();
    expect(historyApi.getMessages).toHaveBeenCalledTimes(1);

    const pending = deferred<{ messages: ReturnType<typeof message>[] }>();
    revision("v2");
    historyApi.getMessages.mockReturnValueOnce(pending.promise);
    await poll();
    expect(mounted.root.querySelector("#msg-assistant-1")).toBe(original);
    expect(mounted.root.textContent).not.toContain("Loading…");
    pending.resolve({ messages: [
      message({ id: "assistant-1", text: "Revised message" }),
      message({ id: "assistant-2", text: "New message" }),
    ] });
    await flush();
    expect(mounted.root.querySelector("#msg-assistant-1")).toBe(original);
    expect(original?.textContent).toContain("Revised message");
    expect(mounted.root.querySelector("#msg-assistant-2")?.textContent).toContain("New message");
    expect(scrollTop).toBe(1832);
    expect(renderer.clearCache).not.toHaveBeenCalled();
  });

  it("keeps the visible row, query and filter while reading, and resumes follow on demand", async () => {
    mounted = await mountDetail();
    click("Assistant");
    const search = mounted.root.querySelector<HTMLInputElement>(".search-input")!;
    search.value = "result";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    historyApi.searchSession.mockResolvedValue({ matches: [{ kind: "message", id: "assistant-1", snippet: "result" }] });
    await vi.advanceTimersByTimeAsync(250);
    scrollTop = 300;
    const row = mounted.root.querySelector("#msg-assistant-1")!;
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
      const top = 340 + (mounted!.root.querySelector("#msg-inserted") ? 150 : 0) - scrollTop;
      return new DOMRect(0, top, 300, 300);
    });
    revision("v2");
    historyApi.getMessages.mockResolvedValue({ messages: [
      message({ id: "inserted", text: "Inserted" }),
      message({ id: "assistant-1", text: "Revised result" }),
      message({ id: "hidden", role: "user", text: "Hidden by filter" }),
    ] });
    await poll();
    expect(scrollTop).toBe(450);
    expect(row.getBoundingClientRect().top).toBe(40);
    expect(mounted.root.querySelector("#msg-hidden")).toBeNull();
    expect(search.value).toBe("result");
    expect(mounted.root.querySelector(".match-snippet")?.textContent).toBe("result");
    expect(row.querySelector("mark")?.textContent).toBe("result");

    click("有新内容 · 查看最新");
    await flush();
    expect(scrollTop).toBe(1232);
    expect(mounted.root.textContent).not.toContain("查看最新");
    revision("v3");
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "assistant-3", text: "Latest" })] });
    await poll();
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 2000, behavior: "auto" });
    expect(mounted.root.querySelector("#msg-assistant-3")?.textContent).toContain("Latest");
  });

  it("refreshes tool state in place and loads stale tabs only when opened", async () => {
    historyApi.getTools.mockResolvedValue({ tools: [{ id: "tool-1", tool_name: "apply_patch", status: "running" }] });
    mounted = await mountDetail();
    click("Tools");
    await flush();
    const tool = mounted.root.querySelector("#tool-tool-1");
    revision("v2");
    historyApi.getTools.mockResolvedValue({ tools: [{ id: "tool-1", tool_name: "apply_patch", status: "completed" }] });
    await poll();
    expect(tool?.textContent).toContain("completed");
    expect(mounted.root.querySelector("#tool-tool-1")).toBe(tool);
    expect(historyApi.getMessages).toHaveBeenCalledTimes(1);
    click("Diff");
    await flush();
    expect(historyApi.getTools).toHaveBeenCalledTimes(2);
    click("Conversation");
    await flush();
    expect(historyApi.getMessages).toHaveBeenCalledTimes(2);
  });

  it("follows when an opened cached tab grows and only reports visible Diff changes", async () => {
    const tool = { id: "tool-1", tool_name: "apply_patch", status: "running", command_text: "Patch body" };
    historyApi.getTools.mockResolvedValue({ tools: [tool] });
    mounted = await mountDetail();
    click("Tools");
    await flush();
    click("Conversation");
    await flush();
    revision("v2");
    await poll();

    const other = { ...tool, id: "tool-2" };
    historyApi.getTools.mockResolvedValue({ tools: [tool, other] });
    click("Tools");
    await flush();
    expect(scrollTop).toBe(1832);

    click("Diff");
    await flush();
    scrollTop = 300;
    revision("v3");
    historyApi.getTools.mockResolvedValue({ tools: [{ ...tool, status: "completed" }, other] });
    await poll();
    expect(mounted.root.querySelector(".live-jump")).toBeNull();

    const inflight = deferred<{ tools: typeof tool[] }>();
    click("Tools");
    await flush();
    revision("v4");
    historyApi.getTools.mockReturnValueOnce(inflight.promise);
    await poll();
    click("Diff");
    await flush();
    inflight.resolve({ tools: [{ ...tool, command_text: "Updated patch body" }, other] });
    await flush();
    expect(mounted.root.querySelector(".diff")?.textContent).toBe("Updated patch body");
    expect(mounted.root.querySelector(".live-jump")).not.toBeNull();
  });

  it("does not rerender unchanged Markdown when refreshed responses contain new objects", async () => {
    const renderer = asyncRenderer();
    const render = vi.spyOn(renderer, "render");
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(renderer);
    const original = message({ id: "stable", text: "```go\nvar cached = 1\n```" });
    historyApi.getMessages.mockResolvedValue({ messages: [original] });
    mounted = await mountDetail();
    const code = mounted.root.querySelector("#msg-stable pre");
    expect(code).not.toBeNull();
    render.mockClear();

    revision("v2");
    historyApi.getMessages.mockResolvedValue({ messages: [{ ...original }, message({ id: "new", text: "Added" })] });
    await poll();
    expect(mounted.root.querySelector("#msg-stable pre")).toBe(code);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith("Added", "");

    render.mockClear();
    revision("v3");
    historyApi.getMessages.mockResolvedValue({ messages: [
      message({ id: "new", text: "Added" }), { ...original },
    ] });
    await poll();
    expect(mounted.root.querySelector("#msg-stable pre")).toBe(code);
    expect(render).not.toHaveBeenCalled();
  });

  it("aborts a stalled request at its deadline, keeps the data and retries", async () => {
    mounted = await mountDetail();
    historyApi.getHistory.mockImplementationOnce((_id: string, signal: AbortSignal) => pendingUntilAbort(signal));
    await poll();
    const stalled = historyApi.getHistory.mock.calls[1][1] as AbortSignal;
    await vi.advanceTimersByTimeAsync(7999);
    expect(stalled.aborted).toBe(false);
    expect(historyApi.getHistory).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(stalled.aborted).toBe(true);
    expect(mounted.root.querySelector("#msg-assistant-1")).not.toBeNull();
    expect(mounted.root.textContent).toContain("自动重试");

    revision("v2");
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "after-timeout", text: "Recovered" })] });
    await poll();
    expect(mounted.root.querySelector("#msg-after-timeout")).not.toBeNull();
    expect(mounted.root.textContent).not.toContain("自动重试");
  });

  it("cancels the in-flight poll on hide and refreshes on show before the old deadline", async () => {
    mounted = await mountDetail();
    revision("v2");
    historyApi.getMessages.mockImplementationOnce((_id: string, signal: AbortSignal) => pendingUntilAbort(signal));
    await poll();
    const stalled = historyApi.getMessages.mock.calls[1][1] as AbortSignal;
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(stalled.aborted).toBe(true);
    await flush();
    expect(mounted.root.textContent).not.toContain("自动重试");

    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "visible", text: "Visible" })] });
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(mounted.root.querySelector("#msg-visible")).not.toBeNull();
    expect(historyApi.getHistory).toHaveBeenCalledTimes(3);
  });

  it("pauses when hidden, resumes immediately, and retries a failed tab refresh", async () => {
    mounted = await mountDetail();
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await poll();
    expect(historyApi.getHistory).toHaveBeenCalledTimes(1);

    revision("v2");
    historyApi.getMessages.mockRejectedValueOnce(new Error("offline"));
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(historyApi.getHistory).toHaveBeenCalledTimes(2);
    expect(mounted.root.querySelector("#msg-assistant-1")).not.toBeNull();
    expect(mounted.root.textContent).toContain("自动重试");

    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "recovered", text: "Recovered" })] });
    await poll();
    expect(mounted.root.querySelector("#msg-recovered")).not.toBeNull();
    expect(mounted.root.textContent).not.toContain("自动重试");
  });

  it("keeps a detected revision when the current tab fails so switching reads the latest data", async () => {
    historyApi.getTools.mockResolvedValue({ tools: [{ id: "tool-1", tool_name: "exec_command", status: "running" }] });
    mounted = await mountDetail();
    click("Tools");
    await flush();
    click("Conversation");
    await flush();

    revision("v2");
    historyApi.getMessages.mockRejectedValueOnce(new Error("offline"));
    await poll();
    expect(mounted.root.textContent).toContain("自动重试");

    historyApi.getTools.mockResolvedValue({ tools: [{ id: "tool-1", tool_name: "exec_command", status: "completed" }] });
    click("Tools");
    await flush();
    expect(mounted.root.querySelector("#tool-tool-1")?.textContent).toContain("completed");
  });

  it("does not overlap polls and ignores responses after navigating to another session", async () => {
    mounted = await mountDetail();
    const pending = deferred<{ messages: ReturnType<typeof message>[] }>();
    revision("v2");
    historyApi.getMessages.mockReturnValueOnce(pending.promise);
    await poll();
    await poll();
    expect(historyApi.getHistory).toHaveBeenCalledTimes(2);
    const signal = historyApi.getMessages.mock.calls[1][1] as AbortSignal;

    historyApi.getHistory.mockResolvedValue({ id: "session-2", thread_id: "session-2", updated_at: "other" });
    historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "other", text: "Other session" })] });
    await mounted.router.push("/history/session-2");
    await flush();
    expect(signal.aborted).toBe(true);
    pending.resolve({ messages: [message({ id: "wrong", text: "Previous session" })] });
    await flush();
    expect(mounted.root.querySelector("#msg-other")).not.toBeNull();
    expect(mounted.root.querySelector("#msg-wrong")).toBeNull();

    await mounted.router.push("/history");
    await flush();
    await poll();
    expect(historyApi.getHistory).toHaveBeenCalledTimes(3);
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("HistoryDetail Markdown rendering", () => {
  it("shows safe Markdown first and upgrades it after the session renderer initializes", async () => {
    const renderer = asyncRenderer();
    const pending = deferred<SessionMarkdownRenderer>();
    sessionMarkdown.createSessionMarkdownRenderer.mockReturnValue(pending.promise);
    const mounted = await mountDetail();

    const assistant = mounted.root.querySelector<HTMLElement>('.message[data-role="assistant"]')!;
    expect(assistant.querySelector("h2")?.textContent).toBe("Rich result");
    expect(assistant.querySelector("table")).not.toBeNull();
    expect(assistant.querySelector("[data-session-rendered]")).toBeNull();
    expect(assistant.innerHTML).not.toContain("<script>");
    expect(assistant.innerHTML).toContain("&lt;script&gt;");
    expect(assistant.querySelector(".message-body")?.className).toContain("markdown-body");

    pending.resolve(renderer);
    await flush();

    expect(assistant.querySelector("[data-session-rendered]")).not.toBeNull();
    expect(assistant.querySelector("pre code")?.textContent).toContain('const answer = "yes";');
    mounted.app.unmount();
  });

  it("clears the cache and ignores a renderer that resolves after leaving the page", async () => {
    const renderer = asyncRenderer();
    const pending = deferred<SessionMarkdownRenderer>();
    sessionMarkdown.createSessionMarkdownRenderer.mockReturnValue(pending.promise);
    const mounted = await mountDetail();

    mounted.app.unmount();
    pending.resolve(renderer);
    await flush();

    expect(renderer.clearCache).toHaveBeenCalledOnce();
  });

  it("keeps the baseline renderer when session rendering fails", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockRejectedValue(new Error("load failed"));
    const mounted = await mountDetail();

    const assistant = mounted.root.querySelector<HTMLElement>('.message[data-role="assistant"]')!;
    expect(assistant.querySelector("h2")?.textContent).toBe("Rich result");
    expect(assistant.querySelector("[data-session-rendered]")).toBeNull();
    expect(assistant.innerHTML).not.toContain("<script>");
    mounted.app.unmount();
  });

  it("renders reasoning summaries through the same Markdown path with the reasoning treatment", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "reasoning-1",
          channel: "reasoning",
          text: "### Thought\n\n- **checked** the plan",
          markdown_text: "### Thought\n\n- **checked** the plan",
        }),
      ],
    });
    const mounted = await mountDetail();

    const filter = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Reasoning summary"
    );
    filter?.click();
    await flush();

    const reasoning = mounted.root.querySelector<HTMLElement>(".message--reasoning")!;
    expect(reasoning.querySelector("h3")?.textContent).toBe("Thought");
    expect(reasoning.querySelector(".message-body strong")?.textContent).toBe("checked");
    expect(reasoning.querySelector(".message-body")?.classList.contains("reasoning-text")).toBe(true);
    expect(reasoning.querySelector("[data-session-rendered]")).not.toBeNull();
    mounted.app.unmount();
  });

  it("shows readable session title, message metadata, code block copy bar, outline jump, and hidden-match filter switch", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    historyApi.getHistory.mockResolvedValue({
      id: "session-1",
      thread_id: "thread-abcdef1234567890",
      display_title: "Fix gzip and image export",
      rollout_path: "/tmp/rollout.jsonl",
      cwd: "/workspace/demo",
      model: "gpt-5",
      turn_count: 2,
      total_tokens: 42,
      is_ongoing: false,
      updated_at: "v1",
    });
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "u1",
          role: "user",
          sequence: 0,
          text: "First prompt question",
          markdown_text: "First prompt question",
          copy_text: "First prompt question",
        }),
        message({
          id: "r1",
          role: "assistant",
          channel: "reasoning",
          sequence: 1,
          text: "Hidden secret reasoning token",
          markdown_text: "Hidden secret reasoning token",
          copy_text: "Hidden secret reasoning token",
        }),
        message({
          id: "a1",
          role: "assistant",
          sequence: 2,
          text: "```go\npackage main\n```",
          markdown_text: "```go\npackage main\n```",
          copy_text: "```go\npackage main\n```",
        }),
      ],
    });
    historyApi.searchSession.mockResolvedValue({
      query: "reasoning",
      matches: [{ kind: "message", id: "r1", ref: "1", snippet: "Hidden secret reasoning token" }],
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    try {
      const mounted = await mountDetail();
      expect(mounted.root.querySelector("h1")?.textContent).toBe("Fix gzip and image export");
      expect(document.title).toBe("Fix gzip and image export — Agent Observatory");
      expect(mounted.root.querySelector(".hd-thread")?.textContent?.trim()).toBe("thread-abcdef1234567");
      expect(mounted.root.querySelector("#msg-u1 .msg-seq")?.textContent).toBe("#1");
      expect(mounted.root.querySelector("#msg-u1 .msg-time")?.textContent).not.toBe("");

      // Code block gets language badge and copy button.
      const codeBar = mounted.root.querySelector("#msg-a1 .code-block-bar")!;
      expect(codeBar.querySelector(".code-block-lang")?.textContent).toBe("go");
      codeBar.querySelector<HTMLButtonElement>(".code-copy-btn")!.click();
      await flush();
      expect(writeText).toHaveBeenCalledWith("package main\n");

      // Outline lists user prompts and jumps on click.
      const outlineBtn = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.includes("Outline (1)"))!;
      outlineBtn.click();
      await flush();
      expect(mounted.root.querySelector(".outline-item")?.textContent).toContain("First prompt question");
      mounted.root.querySelector<HTMLButtonElement>(".outline-item")!.click();
      await flush();
      expect(scrollIntoView).toHaveBeenCalled();

      // Search match for hidden reasoning message switches filter from Focused -> All and scrolls.
      expect(mounted.root.querySelector("#msg-r1")).toBeNull();
      const search = mounted.root.querySelector<HTMLInputElement>(".search-input")!;
      search.value = "reasoning";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => window.setTimeout(resolve, 280));
      await flush();
      mounted.root.querySelector<HTMLButtonElement>(".match")!.click();
      await flush();
      expect(mounted.root.querySelector("#msg-r1")).not.toBeNull();
      expect(mounted.root.querySelector("#msg-r1")?.classList.contains("flash")).toBe(true);

      mounted.app.unmount();
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("supports single-message image copy with download fallback and multi-message Q&A selection export", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 880, 260));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
      cb(new Blob(["png-data"], { type: "image/png" }))
    );
    class FakeImage {
      decoding = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Blob>) {}
    });
    const write = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("clipboard denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    const createUrl = vi.fn().mockReturnValue("blob:saved-png");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    try {
      const mounted = await mountDetail();
      // Single-message copy PNG succeeds.
      mounted.root.querySelector<HTMLButtonElement>("#msg-user-1 .copy-image-btn")!.click();
      await flush();
      expect(write).toHaveBeenCalledTimes(1);
      expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("Copied message #1 as PNG");

      // Multi-message Share image mode with Select Q&A + fallback download when clipboard fails.
      const shareBtn = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.includes("Share image"))!;
      shareBtn.click();
      await flush();

      mounted.root.querySelector<HTMLButtonElement>("#msg-user-1 .select-qa-btn")!.click();
      await flush();
      expect(mounted.root.querySelector(".image-bar__count")?.textContent).toBe("2 selected");

      const copyPngBtn = [...mounted.root.querySelectorAll<HTMLButtonElement>(".image-bar button")]
        .find((button) => button.textContent?.includes("Copy PNG"))!;
      vi.useFakeTimers();
      copyPngBtn.click();
      await flush();
      expect(write).toHaveBeenCalledTimes(2);
      expect(createUrl).toHaveBeenCalledOnce();
      expect(anchorClick).toHaveBeenCalledOnce();
      expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("downloaded");
      vi.advanceTimersByTime(1000);
      expect(revokeUrl).toHaveBeenCalledWith("blob:saved-png");

      mounted.app.unmount();
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps code-block-bars paired with each pre when a Mermaid message has multiple code blocks across Shiki upgrade", async () => {
    drawMermaidSvg.mockResolvedValue('<svg viewBox="0 0 400 120"><title>Mixed</title></svg>');
    const pendingRenderer = deferred<SessionMarkdownRenderer>();
    sessionMarkdown.createSessionMarkdownRenderer.mockReturnValue(pendingRenderer.promise);
    const mixedText = "```go\nvar x = 1\n```\n\n```\nplain text\n```\n\n```mermaid\nflowchart LR\nA-->B\n```";
    historyApi.getMessages.mockResolvedValue({
      messages: [message({ id: "mixed-1", text: mixedText, markdown_text: mixedText })],
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const mounted = await mountDetail();
      expect(mounted.root.querySelectorAll("#msg-mixed-1 .code-block-bar")).toHaveLength(2);

      pendingRenderer.resolve({
        // Upgrade only the go block so Vue patches the first <pre> while reusing the plain <pre>.
        render: (source, term) =>
          renderMarkdown(source, term).replace(
            '<pre><code class="language-go">',
            '<pre data-language="go" class="shiki"><code class="language-go">'
          ),
        clearCache: vi.fn(),
      });
      await flush();

      const bars = [...mounted.root.querySelectorAll<HTMLElement>("#msg-mixed-1 .code-block-bar")];
      expect(bars).toHaveLength(2);
      expect(bars.map((bar) => bar.querySelector(".code-block-lang")?.textContent)).toEqual(["go", "code"]);
      bars[0].querySelector<HTMLButtonElement>(".code-copy-btn")!.click();
      await flush();
      expect(writeText).toHaveBeenLastCalledWith("var x = 1\n");
      bars[1].querySelector<HTMLButtonElement>(".code-copy-btn")!.click();
      await flush();
      expect(writeText).toHaveBeenLastCalledWith("plain text\n");
      mounted.app.unmount();
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("ignores stale in-flight image capture after navigating to another session", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 880, 220));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
      cb(new Blob(["png-data"], { type: "image/png" }))
    );
    let resolveImgLoad!: () => void;
    class DelayedImage {
      decoding = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        resolveImgLoad = () => this.onload?.();
      }
    }
    vi.stubGlobal("Image", DelayedImage);
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Blob>) {}
    });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    try {
      const mounted = await mountDetail();
      mounted.root.querySelector<HTMLButtonElement>("#msg-user-1 .copy-image-btn")!.click();
      await flush();

      // Navigate away before image rasterization resolves.
      historyApi.getHistory.mockResolvedValue({ id: "session-2", thread_id: "session-2", updated_at: "v2" });
      historyApi.getMessages.mockResolvedValue({ messages: [message({ id: "other-msg", text: "Other" })] });
      await mounted.router.push("/history/session-2");
      await flush();

      resolveImgLoad();
      await flush();
      expect(write).not.toHaveBeenCalled();
      expect(mounted.root.querySelector(".hd-note")).toBeNull();
      mounted.app.unmount();
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("supports /, n/N match cycling with reset on query change, and Escape ignoring fullscreen", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({ id: "m1", role: "user", sequence: 0, text: "alpha one" }),
        message({ id: "m2", role: "assistant", sequence: 1, text: "alpha two" }),
        message({ id: "m3", role: "assistant", sequence: 2, text: "beta zero" }),
      ],
    });
    historyApi.searchSession.mockResolvedValueOnce({
      query: "alpha",
      matches: [
        { kind: "message", id: "m1", ref: "0", snippet: "alpha one" },
        { kind: "message", id: "m2", ref: "1", snippet: "alpha two" },
      ],
    }).mockResolvedValueOnce({
      query: "beta",
      matches: [
        { kind: "message", id: "m3", ref: "2", snippet: "beta zero" },
      ],
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const mounted = await mountDetail();
    // '/' focuses search input.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    expect(document.activeElement).toBe(mounted.root.querySelector(".search-input"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.activeElement).not.toBe(mounted.root.querySelector(".search-input"));

    const search = mounted.root.querySelector<HTMLInputElement>(".search-input")!;
    search.value = "alpha";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => window.setTimeout(resolve, 280));
    await flush();

    // Press 'n' twice to advance through m1 -> m2.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await flush();
    expect(mounted.root.querySelector("#msg-m1")?.classList.contains("flash")).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await flush();
    expect(mounted.root.querySelector("#msg-m2")?.classList.contains("flash")).toBe(true);

    // Changing query resets activeMatchIndex so 'n' lands on index 0 (m3).
    search.value = "beta";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => window.setTimeout(resolve, 280));
    await flush();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await flush();
    expect(mounted.root.querySelector("#msg-m3")?.classList.contains("flash")).toBe(true);

    // Escape should not exit Share image mode while document.fullscreenElement is active.
    const shareBtn = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Share image"))!;
    shareBtn.click();
    await flush();
    expect(mounted.root.querySelector(".image-bar")).not.toBeNull();
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: document.body });
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
      expect(mounted.root.querySelector(".image-bar")).not.toBeNull();
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(mounted.root.querySelector(".image-bar")).toBeNull();

    mounted.app.unmount();
  });
});

describe("HistoryDetail selection image capture and export privacy", () => {
  let capturedSvgs: string[];

  function stubImageExport() {
    capturedSvgs = [];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 880, 260));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
      cb(new Blob(["png-data"], { type: "image/png" })),
    );
    class CapturingImage {
      decoding = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        capturedSvgs.push(decodeURIComponent(value));
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", CapturingImage);
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Blob>) {}
    });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    const createUrl = vi.fn().mockReturnValue("blob:captured-png");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    return { write, createUrl, revokeUrl, anchorClick };
  }

  function selectText(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    return selection;
  }

  function findButton(root: ParentNode, label: string): HTMLButtonElement | undefined {
    return [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.trim().includes(label),
    );
  }

  afterEach(() => {
    resetImageExportSettings();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(navigator, "clipboard");
    vi.unstubAllGlobals();
  });

  it("shows a selection bubble, preserves selection on mousedown, and copies only the selected text", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({ id: "user-1", role: "user", text: "Secret prompt", markdown_text: "Secret prompt" }),
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 1,
          text: "Assistant answer with **bold** and details.",
          markdown_text: "Assistant answer with **bold** and details.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const assistantBody = mounted.root.querySelector("#msg-assistant-1 .message-body")!;
    const textNode = assistantBody.querySelector("p")!.firstChild!;
    selectText(textNode, 0, textNode, 9);
    await flush();

    const bubble = mounted.root.querySelector<HTMLElement>('[data-testid="selection-bubble"]')!;
    expect(bubble).not.toBeNull();
    const copySelection = findButton(bubble, "Copy selection PNG")!;
    expect(copySelection).toBeDefined();
    expect(findButton(bubble, "Download PNG")).toBeDefined();
    const bubbleMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    copySelection.dispatchEvent(bubbleMouseDown);
    expect(bubbleMouseDown.defaultPrevented).toBe(true);

    const assistantImageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(assistantImageBtn.textContent?.trim()).toBe("Image (selection)");
    expect(assistantImageBtn.title).toBe("Copy selection as PNG image");
    expect(assistantImageBtn.getAttribute("aria-label")).toBe("Copy selection as image");
    const imageMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    assistantImageBtn.dispatchEvent(imageMouseDown);
    expect(imageMouseDown.defaultPrevented).toBe(true);
    const userImageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-user-1 .copy-image-btn")!;
    expect(userImageBtn.textContent?.trim()).toBe("Image");
    expect(userImageBtn.title).toBe("Copy message as PNG image");

    copySelection.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain("Assistant");
    expect(capturedSvgs[0]).not.toContain("bold");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("Copied selection as PNG");
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
    mounted.app.unmount();
  });

  it("renders selection PNGs with model hidden, user prompts hidden, and paths hidden", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    updateImageExportSettings({ showModel: false, showUserMessages: false, pathDisplay: "hidden" });
    historyApi.getHistory.mockResolvedValue({
      id: "session-1",
      thread_id: "session-1",
      display_title: "Secret prompt title",
      cwd: "/workspace/demo",
      model: "e2e-model",
      updated_at: "v1",
    });
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({ id: "assistant-1", role: "assistant", sequence: 0, text: "Path at `/workspace/demo/frontend/src/App.vue` and /Users/alice/notes.md", markdown_text: "Path at `/workspace/demo/frontend/src/App.vue` and /Users/alice/notes.md" }),
      ],
    });

    const mounted = await mountDetail();
    const code = mounted.root.querySelector("#msg-assistant-1 .message-body code")!;
    const textNode = code.firstChild!;
    selectText(textNode, 0, textNode, 14);
    await flush();
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).not.toBeNull();

    findButton(mounted.root, "Copy selection PNG")!.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs).toHaveLength(1);
    const svg = capturedSvgs[0];
    expect(svg).not.toContain("e2e-model");
    expect(svg).not.toContain("Secret prompt title");
    expect(svg).toContain("Assistant response");
    expect(svg).not.toContain("/workspace/demo");
    expect(svg).not.toContain("/Users/alice");
    expect(svg).toContain("[path]");
    mounted.app.unmount();
  });

  it("uses the selection when clicking the message Image button", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant answer with **bold** and details.",
          markdown_text: "Assistant answer with **bold** and details.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const textNode = mounted.root.querySelector("#msg-assistant-1 .message-body p")!.firstChild!;
    selectText(textNode, 0, textNode, 9);
    await flush();
    const imageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(imageBtn.textContent?.trim()).toBe("Image (selection)");
    imageBtn.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs[0]).toContain("Assistant");
    expect(capturedSvgs[0]).not.toContain("bold");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("Copied selection as PNG");
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
    expect(imageBtn.title).toBe("Copy selection as PNG image");
    expect(imageBtn.getAttribute("aria-label")).toBe("Copy selection as image");
    mounted.app.unmount();
  });

  it("keeps the selection target and exports the selection on repeated mousedown/mouseup/click", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant answer with **bold** and details.",
          markdown_text: "Assistant answer with **bold** and details.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const textNode = mounted.root.querySelector("#msg-assistant-1 .message-body p")!.firstChild!;
    selectText(textNode, 0, textNode, 9);
    await flush();

    const clickImageButton = async () => {
      const imageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
      const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      imageBtn.dispatchEvent(mousedown);
      expect(mousedown.defaultPrevented).toBe(true);
      imageBtn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
      await flush();
      expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).not.toBeNull();
      imageBtn.click();
      await flush();
      expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
      expect(imageBtn.title).toBe("Copy selection as PNG image");
      expect(imageBtn.getAttribute("aria-label")).toBe("Copy selection as image");
    };

    const initialBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(initialBtn.textContent?.trim()).toBe("Image (selection)");
    expect(initialBtn.title).toBe("Copy selection as PNG image");

    await clickImageButton();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain("Assistant");
    expect(capturedSvgs[0]).not.toContain("bold");

    await clickImageButton();
    expect(write).toHaveBeenCalledTimes(2);
    expect(capturedSvgs).toHaveLength(2);
    expect(capturedSvgs[1]).toContain("Assistant");
    expect(capturedSvgs[1]).not.toContain("bold");

    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await flush();
    const clearedBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(clearedBtn.title).toBe("Copy message as PNG image");
    expect(clearedBtn.getAttribute("aria-label")).toBe("Copy message as image");
    clearedBtn.click();
    await flush();
    expect(write).toHaveBeenCalledTimes(3);
    expect(capturedSvgs).toHaveLength(3);
    expect(capturedSvgs[2]).toContain("Assistant answer with");
    expect(capturedSvgs[2]).toContain("bold");
    mounted.app.unmount();
  });

  it("sanitizes visible export titles when exporting a selection with paths hidden", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    updateImageExportSettings({ showUserMessages: true, pathDisplay: "hidden" });
    historyApi.getHistory.mockResolvedValue({
      id: "session-1",
      thread_id: "session-1",
      display_title: "Open /Users/alice/project/a.ts",
      cwd: "/Users/alice/project",
      model: "e2e-model",
      updated_at: "v1",
    });
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant answer with **bold** and details.",
          markdown_text: "Assistant answer with **bold** and details.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const textNode = mounted.root.querySelector("#msg-assistant-1 .message-body p")!.firstChild!;
    selectText(textNode, 0, textNode, 9);
    await flush();
    findButton(mounted.root, "Copy selection PNG")!.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain("Open [path]");
    expect(capturedSvgs[0]).toContain("Assistant");
    expect(capturedSvgs[0]).not.toContain("/Users/alice/project");
    expect(capturedSvgs[0]).not.toContain("a.ts");
    mounted.app.unmount();
  });

  it("downloads the selected message region when clipboard fails and clears the selection bubble", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write, createUrl, revokeUrl, anchorClick } = stubImageExport();
    write.mockRejectedValueOnce(new Error("clipboard denied"));
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant answer with **bold** and details.",
          markdown_text: "Assistant answer with **bold** and details.",
        }),
      ],
    });

    try {
      const mounted = await mountDetail();
      const textNode = mounted.root.querySelector("#msg-assistant-1 .message-body p")!.firstChild!;
      selectText(textNode, 0, textNode, 9);
      await flush();
      expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).not.toBeNull();
      const imageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
      expect(imageBtn.textContent?.trim()).toBe("Image (selection)");

      vi.useFakeTimers();
      imageBtn.click();
      await flush();
      expect(write).toHaveBeenCalledOnce();
      expect(createUrl).toHaveBeenCalledOnce();
      expect(anchorClick).toHaveBeenCalledOnce();
      expect(capturedSvgs).toHaveLength(1);
      expect(capturedSvgs[0]).toContain("Assistant");
      expect(capturedSvgs[0]).not.toContain("bold");
      expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("downloaded");
      expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
      expect(imageBtn.title).toBe("Copy selection as PNG image");
      expect(imageBtn.getAttribute("aria-label")).toBe("Copy selection as image");
      vi.advanceTimersByTime(1000);
      expect(revokeUrl).toHaveBeenCalledWith("blob:captured-png");
      mounted.app.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not treat header role selections as exportable image selections", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant body answer.",
          markdown_text: "Assistant body answer.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const roleText = mounted.root.querySelector("#msg-assistant-1 .role")!.firstChild!;
    selectText(roleText, 0, roleText, 9);
    await flush();
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
    const imageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(imageBtn.textContent?.trim()).toBe("Image");
    expect(imageBtn.title).toBe("Copy message as PNG image");
    expect(imageBtn.getAttribute("aria-label")).toBe("Copy message as image");

    imageBtn.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain("Assistant body answer.");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("Copied message #1 as PNG");
    expect(mounted.root.querySelector(".hd-note")?.textContent).not.toContain("hidden by image export settings");
    mounted.app.unmount();
  });

  it("reports empty non-body selections accurately without blaming hidden user prompts", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 0,
          text: "Assistant body answer.",
          markdown_text: "Assistant body answer.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const body = mounted.root.querySelector<HTMLElement>("#msg-assistant-1 .message-body")!;
    body.innerHTML = "   ";
    const roleText = mounted.root.querySelector("#msg-assistant-1 .role")!.firstChild!;
    const bodyText = body.firstChild!;
    selectText(roleText, 0, bodyText, 1);
    await flush();
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).not.toBeNull();
    const imageBtn = mounted.root.querySelector<HTMLButtonElement>("#msg-assistant-1 .copy-image-btn")!;
    expect(imageBtn.textContent?.trim()).toBe("Image (selection)");

    imageBtn.click();
    await flush();
    expect(write).not.toHaveBeenCalled();
    expect(capturedSvgs).toHaveLength(0);
    const note = mounted.root.querySelector(".hd-note")?.textContent ?? "";
    expect(note).toContain("Selection does not include any exportable message text");
    expect(note).not.toContain("hidden by image export settings");
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
    mounted.app.unmount();
  });

  it("blocks user message exports and filters user messages from batch exports when user prompts are hidden", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    updateImageExportSettings({ showUserMessages: false });
    historyApi.getHistory.mockResolvedValue({
      id: "session-1",
      thread_id: "session-1",
      display_title: "User secret question",
      cwd: "/workspace/demo",
      model: "e2e-model",
      updated_at: "v1",
    });
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({ id: "user-1", role: "user", text: "Give me **colored** Markdown", markdown_text: "Give me **colored** Markdown" }),
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 1,
          text: "## Rich result\n\nAssistant-only answer.",
          markdown_text: "## Rich result\n\nAssistant-only answer.",
        }),
      ],
    });

    const mounted = await mountDetail();
    mounted.root.querySelector<HTMLButtonElement>("#msg-user-1 .copy-image-btn")!.click();
    await flush();
    expect(write).not.toHaveBeenCalled();
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("hidden by image export settings");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("/settings");

    findButton(mounted.root, "Share image")!.click();
    await flush();
    expect(mounted.root.querySelector(".image-bar")?.textContent).toContain("Prompts hidden");
    expect(mounted.root.querySelector(".image-bar")?.textContent).toContain("Privacy settings");
    findButton(mounted.root, "Select visible")!.click();
    await flush();
    findButton(mounted.root, "Copy PNG")!.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(capturedSvgs[0]).toContain("Assistant response");
    expect(capturedSvgs[0]).not.toContain("User secret question");
    expect(capturedSvgs[0]).toContain("Rich result");
    expect(capturedSvgs[0]).not.toContain("Give me");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("1 user message filtered");

    findButton(mounted.root, "Clear")!.click();
    await flush();
    mounted.root.querySelector<HTMLInputElement>("#msg-user-1 .message-select input")!.click();
    await flush();
    findButton(mounted.root, "Copy PNG")!.click();
    await flush();
    expect(write).toHaveBeenCalledOnce();
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("1 user message hidden by image export settings");
    mounted.app.unmount();
  });

  it("skips user fragments in cross-message selections when user prompts are hidden", async () => {
    sessionMarkdown.createSessionMarkdownRenderer.mockResolvedValue(asyncRenderer());
    const { write } = stubImageExport();
    updateImageExportSettings({ showUserMessages: false });
    historyApi.getMessages.mockResolvedValue({
      messages: [
        message({ id: "user-1", role: "user", text: "Secret user question", markdown_text: "Secret user question" }),
        message({
          id: "assistant-1",
          role: "assistant",
          sequence: 1,
          text: "## Assistant heading\n\nAssistant details.",
          markdown_text: "## Assistant heading\n\nAssistant details.",
        }),
      ],
    });

    const mounted = await mountDetail();
    const userText = mounted.root.querySelector("#msg-user-1 .message-body p")!.firstChild!;
    const assistantText = mounted.root.querySelector("#msg-assistant-1 .message-body h2")!.firstChild!;
    selectText(userText, 0, assistantText, 9);
    await flush();
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).not.toBeNull();
    findButton(mounted.root, "Download PNG")!.click();
    await flush();
    expect(write).not.toHaveBeenCalled();
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain("Assistant");
    expect(capturedSvgs[0]).not.toContain("Secret user question");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("Downloaded");
    expect(mounted.root.querySelector(".hd-note")?.textContent).toContain("1 user message filtered");
    expect(mounted.root.querySelector('[data-testid="selection-bubble"]')).toBeNull();
    mounted.app.unmount();
  });
});
