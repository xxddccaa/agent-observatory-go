import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const historyApi = vi.hoisted(() => ({ listHistory: vi.fn(), listSessionUsers: vi.fn(), getHistory: vi.fn(), getMessages: vi.fn() }));
const healthApi = vi.hoisted(() => ({ getReadyHealth: vi.fn(), getMeta: vi.fn() }));

vi.mock("../api/history", async (importOriginal) => ({ ...await importOriginal<typeof import("../api/history")>(), ...historyApi }));
vi.mock("../api/health", async (importOriginal) => ({ ...await importOriginal<typeof import("../api/health")>(), ...healthApi }));

import History from "../views/History.vue";
import HistoryDetail from "../views/HistoryDetail.vue";
import AppShell from "../components/AppShell.vue";

const apps: App[] = [];
const rootSession = { id: "root-session", thread_id: "shared-thread", source_uid: 0, source_user: "root", agent: "codex", cwd: null, rollout_path: "/root/rollout", workspace_id: null, ai_title: null, model: null, turn_count: 0, total_tokens: 0, is_ongoing: false, index_status: "indexed", updated_at: null };

async function flush() {
  await Promise.resolve();
  await nextTick();
  await new Promise((resolve) => window.setTimeout(resolve, 0));
  await nextTick();
}

async function mount(path: string, shell = false) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/history", name: "history", component: History },
    { path: "/history/:id", name: "history-detail", component: HistoryDetail, props: true },
    { path: "/:pathMatch(.*)*", component: { template: "<div />" } },
  ] });
  await router.push(path);
  await router.isReady();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const app = createApp(shell ? AppShell : { template: "<router-view />" });
  apps.push(app);
  app.use(router);
  app.mount(root);
  await flush();
  return { root, router };
}

beforeEach(() => {
  localStorage.clear();
  Object.values(historyApi).forEach((mock) => mock.mockReset());
  Object.values(healthApi).forEach((mock) => mock.mockReset());
  historyApi.listHistory.mockResolvedValue({ sessions: [rootSession], next_cursor: "next-page" });
  historyApi.listSessionUsers.mockResolvedValue({ users: [{ uid: 0, username: "root", session_count: 1 }, { uid: 1001, username: "alice", session_count: 2 }] });
  historyApi.getHistory.mockResolvedValue(rootSession);
  historyApi.getMessages.mockResolvedValue({ messages: [] });
  healthApi.getReadyHealth.mockResolvedValue({ status: "ok", version: "test", environment: "test", components: {}, recovery_actions: [] });
  healthApi.getMeta.mockResolvedValue({ app: "agent-observatory", collection_mode: "personal", run_uid: 0, run_user: "root" });
});

afterEach(() => {
  apps.splice(0).forEach((app) => app.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("History account ownership", () => {
  it("restores UID zero from URL and clears pagination when the user changes", async () => {
    const mounted = await mount("/history?source_uid=0&agent=codex&q=existing");
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({ sourceUid: 0, cursor: null }));
    const select = mounted.root.querySelector<HTMLSelectElement>('select[aria-label="Filter sessions by user"]')!;
    expect(select.value).toBe("0");
    expect(mounted.root.querySelector(".user-badge")?.textContent).toBe("root");
    mounted.root.querySelector<HTMLButtonElement>(".load-more")!.click();
    await flush();
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "next-page", sourceUid: 0 }));
    historyApi.listHistory.mockResolvedValue({ sessions: [{ ...rootSession, id: "alice-session", source_uid: 1001, source_user: "alice" }], next_cursor: null });
    select.value = "1001";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: null, sourceUid: 1001 }));
    expect(mounted.router.currentRoute.value.query).toEqual({ source_uid: "1001", agent: "codex", q: "existing" });
    expect(mounted.root.querySelectorAll(".row")).toHaveLength(1);
    expect(mounted.root.querySelector(".load-more")).toBeNull();
  });

  it("keeps the user filter through detail navigation and returning to History", async () => {
    const mounted = await mount("/history?source_uid=0&agent=codex");
    mounted.root.querySelector<HTMLElement>(".group-header")!.click();
    await flush();
    mounted.root.querySelector<HTMLElement>(".session-title")!.click();
    await flush();
    expect(mounted.router.currentRoute.value.path).toBe("/history/root-session");
    expect(mounted.router.currentRoute.value.query.source_uid).toBe("0");
    mounted.root.querySelector<HTMLElement>(".back-link")!.click();
    await flush();
    expect(mounted.router.currentRoute.value.path).toBe("/history");
    expect(mounted.router.currentRoute.value.query.source_uid).toBe("0");
    expect(historyApi.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({ sourceUid: 0, cursor: null }));
  });

  it("labels NULL ownership as unidentified without an unidentified filter", async () => {
    historyApi.listHistory.mockResolvedValue({ sessions: [{ ...rootSession, source_uid: null, source_user: null }], next_cursor: null });
    const mounted = await mount("/history");
    expect(mounted.root.querySelector(".user-badge")?.textContent).toBe("未识别");
    expect(mounted.root.querySelector('select[aria-label="Filter sessions by user"]')?.textContent).not.toContain("未识别");
  });
});

describe("All-users security banner", () => {
  it("shows the collection warning even when the readiness request fails", async () => {
    healthApi.getMeta.mockResolvedValue({ collection_mode: "all-users" });
    healthApi.getReadyHealth.mockRejectedValue(new Error("Readiness unavailable"));
    const mounted = await mount("/history", true);
    expect(mounted.root.querySelector(".collection-warning")?.textContent).toContain("无登录，本机其他用户也能访问");
  });

  it.each(["personal", "all-users"])("shows the warning only in %s mode", async (mode) => {
    healthApi.getMeta.mockResolvedValue({ collection_mode: mode, run_uid: 0, run_user: "root" });
    const mounted = await mount("/history", true);
    const banner = mounted.root.querySelector(".collection-warning");
    if (mode === "all-users") expect(banner?.textContent).toContain("无登录，本机其他用户也能访问");
    else expect(banner).toBeNull();
  });
});
