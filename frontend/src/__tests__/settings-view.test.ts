import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Settings from "../views/Settings.vue";
import {
  DEFAULT_IMAGE_EXPORT_SETTINGS,
  IMAGE_EXPORT_SETTINGS_STORAGE_KEY,
  readImageExportSettings,
  resetImageExportSettings,
  useImageExportSettings,
} from "../utils/image-export-settings";

const mountedApps: { app: ReturnType<typeof createApp>; root: HTMLElement }[] = [];

async function mountSettings() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const app = createApp(Settings);
  app.mount(root);
  await nextTick();
  mountedApps.push({ app, root });
  return { app, root };
}

function storedSettings() {
  const raw = localStorage.getItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

beforeEach(() => {
  localStorage.clear();
  resetImageExportSettings();
});

afterEach(() => {
  while (mountedApps.length) {
    const entry = mountedApps.pop()!;
    entry.app.unmount();
    entry.root.remove();
  }
  localStorage.clear();
  resetImageExportSettings();
});

describe("Settings image export privacy", () => {
  it("renders local-only export preferences with defaults and a live preview", async () => {
    const { root } = await mountSettings();
    expect(root.querySelector("h1")?.textContent).toBe("Settings");
    expect(root.querySelector("h2")?.textContent).toBe("Image Export Privacy");
    expect(root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-testid="path-display-relative"]')?.checked).toBe(true);
    expect(root.querySelector(".settings-preview")?.textContent).toContain("frontend/src/App.vue");
    expect(root.textContent).not.toMatch(/sign in|sign out|log in|log out/i);
  });

  it("persists toggles and path mode to localStorage across remounts", async () => {
    const first = await mountSettings();
    first.root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')!.click();
    first.root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')!.click();
    const hiddenRadio = first.root.querySelector<HTMLInputElement>('[data-testid="path-display-hidden"]')!;
    hiddenRadio.checked = true;
    hiddenRadio.dispatchEvent(new Event("change"));
    await nextTick();

    expect(storedSettings()).toEqual({
      showModel: false,
      showUserMessages: false,
      pathDisplay: "hidden",
    });
    const preview = first.root.querySelector(".settings-preview")?.textContent ?? "";
    expect(preview).toContain("Assistant response");
    expect(preview).toContain("Hidden");
    expect(preview).toContain("[path]");
    expect(preview).not.toContain("/Users/alex");
    first.app.unmount();
    first.root.remove();
    mountedApps.pop();

    const second = await mountSettings();
    expect(second.root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')?.checked).toBe(false);
    expect(second.root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')?.checked).toBe(false);
    expect(second.root.querySelector<HTMLInputElement>('[data-testid="path-display-hidden"]')?.checked).toBe(true);
  });

  it("resets to defaults when Reset to defaults is clicked", async () => {
    const { root } = await mountSettings();
    const { updateImageExportSettings } = useImageExportSettings();
    updateImageExportSettings({ showModel: false, showUserMessages: false, pathDisplay: "absolute" });
    await nextTick();
    expect(storedSettings()).toEqual({ showModel: false, showUserMessages: false, pathDisplay: "absolute" });

    root.querySelector<HTMLButtonElement>('[data-testid="reset-export-settings"]')!.click();
    await nextTick();
    expect(storedSettings()).toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-testid="path-display-relative"]')?.checked).toBe(true);
    expect(root.querySelector(".settings-preview")?.textContent).not.toContain("[path]");
  });
});

describe("image export settings storage safety", () => {
  it("falls back to defaults for corrupt JSON and invalid field values", () => {
    localStorage.setItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY, "{not-json");
    expect(readImageExportSettings()).toEqual(DEFAULT_IMAGE_EXPORT_SETTINGS);

    localStorage.setItem(
      IMAGE_EXPORT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ showModel: "no", showUserMessages: false, pathDisplay: "weird" }),
    );
    expect(readImageExportSettings()).toEqual({
      showModel: true,
      showUserMessages: false,
      pathDisplay: "relative",
    });
  });
});
