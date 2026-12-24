import { createApp, defineComponent, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const historyApi = vi.hoisted(() => ({
  listHistory: vi.fn(),
}));
const insightsApi = vi.hoisted(() => ({
  getInsightsOverview: vi.fn(),
  getInsightsTimeseries: vi.fn(),
  getInsightsLatency: vi.fn(),
  getInsightsTools: vi.fn(),
  getInsightsSkills: vi.fn(),
  getInsightsAgents: vi.fn(),
  getInsightsSources: vi.fn(),
  getInsightsExport: vi.fn(),
  getInsightEvidence: vi.fn(),
  listInsightEvidence: vi.fn(),
}));

vi.mock("../api/history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/history")>();
  return {
    ...actual,
    listHistory: historyApi.listHistory,
  };
});
vi.mock("../api/insights", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/insights")>();
  return { ...actual, ...insightsApi };
});
vi.mock("../components/BaseChart.vue", () => ({
  default: defineComponent({
    props: { label: { type: String, required: true } },
    template: '<div class="chart-stub" :aria-label="label"></div>',
  }),
}));

import History from "../views/History.vue";
import Insights from "../views/Insights.vue";

function jsonWindow() {
  return {
    since: "2026-08-20T00:00:00Z",
    until: "2026-08-27T00:00:00Z",
  };
}

async function mountAt(component: object, path: string) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { template: "<div />" } }],
  });
  await router.push(path);
  await router.isReady();
  const app = createApp(component);
  app.use(router);
  app.mount(root);
  await flush();
  return { app, root, router };
}

async function flush() {
  await Promise.resolve();
  await nextTick();
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await Promise.resolve();
  await nextTick();
}

beforeEach(() => {
  localStorage.clear();
  historyApi.listHistory.mockReset();
  Object.values(insightsApi).forEach((mock) => mock.mockReset());
  historyApi.listHistory.mockResolvedValue({
    sessions: [{
      id: "session-1",
      agent: "codex",
      thread_id: "thread-1",
      rollout_path: "/tmp/rollout",
      cwd: "/workspace/demo",
      workspace_id: null,
      ai_title: "Multi-agent work",
      model: "gpt-test",
      turn_count: 4,
      total_tokens: 1200,
      is_ongoing: false,
      index_status: "indexed",
      updated_at: "2026-08-27T00:00:00Z",
    }],
    next_cursor: null,
  });
  insightsApi.getInsightsOverview.mockResolvedValue({
    ...jsonWindow(),
    totals: {
      session_count: 3,
      turn_count: 9,
      total_tokens: 5000,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_output_tokens: 0,
    },
    quality: { outcomes: {}, validation: {}, confidence: {} },
    by_agent: [
      { agent: "codex", session_count: 2, turn_count: 6, total_tokens: 3200, tool_call_count: 8, failure_count: 1 },
      { agent: "claude", session_count: 1, turn_count: 3, total_tokens: 1800, tool_call_count: 4, failure_count: 0 },
    ],
  });
  insightsApi.getInsightsTimeseries.mockResolvedValue({
    ...jsonWindow(),
    bucket: "day",
    points: [{
      timestamp: "2026-08-26T00:00:00Z",
      session_count: 3,
      turn_count: 9,
      total_tokens: 5000,
      success_count: 6,
      failure_count: 2,
      unknown_count: 1,
    }],
  });
  insightsApi.getInsightsSources.mockResolvedValue({
    sources: [{
      id: "source-1",
      agent: "gemini",
      source_kind: "json",
      source_path: "/tmp/gemini/session.json",
      source_format: "json",
      parser_version: "1",
      status: "indexed",
      record_count: 10,
      byte_size: 100,
      coverage_started_at: null,
      coverage_ended_at: null,
      backfill_cutoff_at: null,
      last_attempt_at: null,
      last_success_at: null,
      last_error_kind: null,
      last_error: null,
      updated_at: null,
    }],
  });
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("history workspace navigation", () => {
  it.each([".group-header", ".group-title", ".group-path"])(
    "opens the workspace through %s and preserves filters when opening a session",
    async (selector) => {
      const mounted = await mountAt(History, "/history?agent=codex&q=existing");
      const header = mounted.root.querySelector<HTMLElement>(".group-header")!;
      const rows = mounted.root.querySelector<HTMLElement>(".group-rows")!;
      expect(header.getAttribute("aria-expanded")).toBe("false");
      expect(rows.style.display).toBe("none");

      mounted.root.querySelector<HTMLElement>(selector)!.click();
      await flush();
      expect(header.getAttribute("aria-expanded")).toBe("true");
      expect(rows.style.display).not.toBe("none");

      rows.querySelector<HTMLElement>(".session-title")!.click();
      await flush();
      expect(mounted.router.currentRoute.value.path).toBe("/history/session-1");
      expect(mounted.router.currentRoute.value.query).toEqual({
        agent: "codex",
        q: "existing",
      });
      mounted.app.unmount();
    }
  );

  it("does not toggle the workspace when selecting its directory path", async () => {
    const mounted = await mountAt(History, "/history");
    const header = mounted.root.querySelector<HTMLElement>(".group-header")!;
    const path = mounted.root.querySelector<HTMLElement>(".group-path")!;
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(path);
    selection.addRange(range);

    path.click();
    await flush();
    expect(selection.toString()).toBe("/workspace/demo");
    expect(header.getAttribute("aria-expanded")).toBe("false");

    selection.removeAllRanges();
    path.click();
    await flush();
    expect(header.getAttribute("aria-expanded")).toBe("true");
    mounted.app.unmount();
  });

  it("toggles with the header keyboard without intercepting the copy button", async () => {
    const mounted = await mountAt(History, "/history");
    const header = mounted.root.querySelector<HTMLElement>(".group-header")!;
    const copy = mounted.root.querySelector<HTMLButtonElement>(".group-copy")!;

    copy.click();
    copy.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(header.getAttribute("aria-expanded")).toBe("false");

    header.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(header.getAttribute("aria-expanded")).toBe("true");

    header.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await flush();
    expect(header.getAttribute("aria-expanded")).toBe("false");
    mounted.app.unmount();
  });

  it("keeps rendered rows intact while loading the next page and supports expand all, ongoing, and time range filters", async () => {
    let resolvePage2!: (value: unknown) => void;
    historyApi.listHistory
      .mockResolvedValueOnce({
        sessions: [
          {
            id: "session-1",
            agent: "codex",
            thread_id: "thread-1",
            rollout_path: "/tmp/rollout.jsonl",
            cwd: "/workspace/demo",
            workspace_id: "ws-1",
            ai_title: "First page session",
            model: "gpt-5",
            turn_count: 1,
            total_tokens: 100,
            is_ongoing: true,
            index_status: "indexed",
            updated_at: "2026-12-24T00:00:00Z",
          },
        ],
        next_cursor: "cursor-page-2",
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolvePage2 = resolve; }));

    const mounted = await mountAt(History, "/history");
    const expandAll = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Expand all")!;
    expandAll.click();
    await flush();
    expect(mounted.root.querySelector(".group-header")?.getAttribute("aria-expanded")).toBe("true");
    expect(mounted.root.querySelectorAll(".row")).toHaveLength(1);

    const loadMore = mounted.root.querySelector<HTMLButtonElement>(".load-more")!;
    loadMore.click();
    await flush();
    expect(mounted.root.querySelectorAll(".row")).toHaveLength(1);
    expect(loadMore.disabled).toBe(true);
    expect(loadMore.textContent?.trim()).toBe("Loading…");

    resolvePage2({
      sessions: [
        {
          id: "session-2",
          agent: "claude",
          thread_id: "thread-2",
          rollout_path: "/tmp/rollout-2.jsonl",
          cwd: "/workspace/demo",
          workspace_id: "ws-1",
          ai_title: "Second page session",
          model: "claude-sonnet",
          turn_count: 2,
          total_tokens: 200,
          is_ongoing: false,
          index_status: "indexed",
          updated_at: "2026-12-23T00:00:00Z",
        },
      ],
      next_cursor: null,
    });
    await flush();
    expect(mounted.root.querySelectorAll(".row")).toHaveLength(2);

    const collapseAll = [...mounted.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Collapse all")!;
    collapseAll.click();
    await flush();
    expect(mounted.root.querySelector(".group-header")?.getAttribute("aria-expanded")).toBe("false");

    historyApi.listHistory.mockResolvedValue({
      sessions: [
        {
          id: "session-1",
          agent: "codex",
          thread_id: "thread-1",
          rollout_path: "/tmp/rollout.jsonl",
          cwd: "/workspace/demo",
          workspace_id: "ws-1",
          ai_title: "First page session",
          model: "gpt-5",
          turn_count: 1,
          total_tokens: 100,
          is_ongoing: true,
          index_status: "indexed",
          updated_at: "2026-12-24T00:00:00Z",
        },
      ],
      next_cursor: null,
    });

    const searchInput = mounted.root.querySelector<HTMLInputElement>('input[aria-label="Search sessions"]')!;
    const callsBeforeSearch = historyApi.listHistory.mock.calls.length;
    searchInput.value = "First";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // Native `search` event fired right after Enter must not double-fetch.
    searchInput.dispatchEvent(new Event("search", { bubbles: true }));
    await flush();
    expect(historyApi.listHistory.mock.calls.length).toBe(callsBeforeSearch + 1);
    expect(mounted.root.querySelector(".group-header")?.getAttribute("aria-expanded")).toBe("true");

    // Clearing the search box via native `search` event triggers a fresh load.
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.dispatchEvent(new Event("search", { bubbles: true }));
    await flush();
    expect(historyApi.listHistory.mock.calls.length).toBe(callsBeforeSearch + 2);

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-24T12:00:00.000Z"));
    historyApi.listHistory.mockResolvedValueOnce({
      sessions: [
        {
          id: "session-1",
          agent: "codex",
          thread_id: "thread-1",
          rollout_path: "/tmp/rollout.jsonl",
          cwd: "/workspace/demo",
          workspace_id: "ws-1",
          ai_title: "First page session",
          model: "gpt-5",
          turn_count: 1,
          total_tokens: 100,
          is_ongoing: true,
          index_status: "indexed",
          updated_at: "2026-12-24T00:00:00Z",
        },
      ],
      next_cursor: "range-cursor-2",
    }).mockResolvedValueOnce({ sessions: [], next_cursor: null });

    const rangeSelect = mounted.root.querySelector<HTMLSelectElement>('select[aria-label="Filter sessions by time range"]')!;
    rangeSelect.value = "7d";
    rangeSelect.dispatchEvent(new Event("change"));
    await flush();
    const expectedSince = new Date(Date.parse("2026-12-24T12:00:00.000Z") - 7 * 86_400_000).toISOString();
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({
      since: expectedSince,
      cursor: null,
    }));
    expect(mounted.router.currentRoute.value.query.range).toBe("7d");

    // Advancing clock before Load more must reuse the snapshotted since cutoff.
    nowSpy.mockReturnValue(Date.parse("2026-12-24T12:05:00.000Z"));
    mounted.root.querySelector<HTMLButtonElement>(".load-more")!.click();
    await flush();
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({
      since: expectedSince,
      cursor: "range-cursor-2",
    }));
    nowSpy.mockRestore();

    const ongoingCheckbox = [...mounted.root.querySelectorAll<HTMLLabelElement>(".subagent-filter")]
      .find((label) => label.textContent?.includes("Ongoing only"))!
      .querySelector<HTMLInputElement>("input")!;
    ongoingCheckbox.checked = true;
    ongoingCheckbox.dispatchEvent(new Event("change"));
    await flush();
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({
      isOngoing: true,
    }));
    expect(mounted.router.currentRoute.value.query.ongoing).toBe("true");

    mounted.app.unmount();
  });
});

describe("multi-agent filters and labels", () => {
  it("renders the History selector and session badge, then preserves search in the agent request", async () => {
    const mounted = await mountAt(History, "/history?q=existing");
    const select = mounted.root.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter sessions by agent"]'
    );
    expect(select?.querySelectorAll("option")).toHaveLength(9);
    expect(mounted.root.textContent).toContain("Codex");
    expect(select!.querySelector<HTMLOptionElement>('option[value="xdcode"]')?.textContent).toBe("XDCode");
    expect(select!.querySelector<HTMLOptionElement>('option[value="pi"]')?.textContent).toBe("Pi");
    expect(select!.querySelector<HTMLOptionElement>('option[value="dsh"]')?.textContent).toBe("DSH");
    const agy = select!.querySelector<HTMLOptionElement>('option[value="agy"]');
    expect(agy?.textContent).toBe("AGY");
    const gemini = select!.querySelector<HTMLOptionElement>('option[value="gemini"]');
    expect(gemini?.textContent).toBe("Gemini CLI");

    select!.value = "claude";
    select!.dispatchEvent(new Event("change"));
    await flush();

    expect(historyApi.listHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "existing", agent: "claude", cursor: null })
    );
    expect(mounted.router.currentRoute.value.query).toEqual({
      q: "existing",
      agent: "claude",
    });
    mounted.app.unmount();
  });

  it("renders all-agent comparison metrics and source agent labels", async () => {
    const mounted = await mountAt(Insights, "/insights");
    const select = mounted.root.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter insights by agent"]'
    );
    expect(select?.querySelectorAll("option")).toHaveLength(9);
    expect(mounted.root.textContent).toContain("Cross-agent comparison");
    expect(mounted.root.textContent).toContain("Codex");
    expect(mounted.root.textContent).toContain("Claude");
    expect(mounted.root.textContent).toContain("3,200");
    expect(
      mounted.root.querySelector('[aria-label^="Cross-agent session"]')
    ).not.toBeNull();

    const sourcesTab = [...mounted.root.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Data Sources");
    sourcesTab?.dispatchEvent(new MouseEvent("click"));
    await flush();
    expect(mounted.root.textContent).toContain("Gemini CLI");

    select!.value = "codex";
    select!.dispatchEvent(new Event("change"));
    await flush();
    expect(insightsApi.getInsightsSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: "7d", agent: "codex" })
    );
    expect(mounted.root.textContent).not.toContain("Cross-agent comparison");
    mounted.app.unmount();
  });

  it("clears old insight values while a custom range is waiting to be applied", async () => {
    const mounted = await mountAt(Insights, "/insights");
    expect(mounted.root.textContent).toContain("5,000");

    const custom = [...mounted.root.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Custom");
    custom?.dispatchEvent(new MouseEvent("click"));
    await flush();

    expect(mounted.root.textContent).toContain(
      "Choose a valid start and end time, then apply."
    );
    expect(mounted.root.textContent).not.toContain("5,000");
    mounted.app.unmount();
  });

  it("does not leave stale insight values visible after a refresh fails", async () => {
    const mounted = await mountAt(Insights, "/insights");
    expect(mounted.root.textContent).toContain("5,000");
    insightsApi.getInsightsOverview.mockRejectedValueOnce(new Error("refresh failed"));

    const refresh = [...mounted.root.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Refresh");
    refresh?.dispatchEvent(new MouseEvent("click"));
    await flush();

    expect(mounted.root.textContent).toContain("refresh failed");
    expect(mounted.root.textContent).not.toContain("5,000");
    mounted.app.unmount();
  });
});
