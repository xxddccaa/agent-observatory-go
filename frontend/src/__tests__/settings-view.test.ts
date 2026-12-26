import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function storageSpyTarget(method: "setItem" | "removeItem"): Storage {
  // Node 25 uses setup.ts's plain memoryStorage (own methods), while jsdom's Storage proxy
  // inherits methods from Storage.prototype, so spies must target whichever object owns them.
  if (Object.prototype.hasOwnProperty.call(window.localStorage, method)) {
    return window.localStorage;
  }
  return Object.getPrototypeOf(window.localStorage) as Storage;
}

beforeEach(() => {
  localStorage.clear();
  resetImageExportSettings();
});

afterEach(() => {
  vi.restoreAllMocks();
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
  it("resolves the object that owns the storage method", () => {
    const proto = {
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    const prototypeBacked = Object.create(proto) as Storage;
    const ownMethods = {
      setItem: vi.fn(),
      removeItem: vi.fn(),
    } as unknown as Storage;
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");

    try {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        writable: true,
        value: prototypeBacked,
      });
      expect(storageSpyTarget("setItem")).toBe(proto);
      expect(storageSpyTarget("removeItem")).toBe(proto);

      Object.defineProperty(window, "localStorage", {
        configurable: true,
        writable: true,
        value: ownMethods,
      });
      expect(storageSpyTarget("setItem")).toBe(ownMethods);
      expect(storageSpyTarget("removeItem")).toBe(ownMethods);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "localStorage", originalDescriptor);
      } else {
        Reflect.deleteProperty(window, "localStorage");
      }
    }
  });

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

  it("keeps unsaved in-memory choices when setItem fails and a component remounts", async () => {
    localStorage.setItem(
      IMAGE_EXPORT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ showModel: true, showUserMessages: true, pathDisplay: "relative" }),
    );
    const setItemSpy = vi.spyOn(storageSpyTarget("setItem"), "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    const first = useImageExportSettings();
    first.updateImageExportSettings({ showModel: false, showUserMessages: false, pathDisplay: "hidden" });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(storedSettings()).toEqual({ showModel: true, showUserMessages: true, pathDisplay: "relative" });
    expect(useImageExportSettings().settings).toEqual({
      showModel: false,
      showUserMessages: false,
      pathDisplay: "hidden",
    });

    const remounted = await mountSettings();
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')?.checked).toBe(false);
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')?.checked).toBe(
      false,
    );
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="path-display-hidden"]')?.checked).toBe(true);
  });

  it("keeps in-memory defaults when removeItem fails and a component remounts", async () => {
    localStorage.setItem(
      IMAGE_EXPORT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ showModel: false, showUserMessages: false, pathDisplay: "hidden" }),
    );
    const first = useImageExportSettings();
    expect(first.settings).toEqual({ showModel: false, showUserMessages: false, pathDisplay: "hidden" });
    const removeItemSpy = vi.spyOn(storageSpyTarget("removeItem"), "removeItem").mockImplementation(() => {
      throw new DOMException("remove failed", "SecurityError");
    });

    first.resetImageExportSettings();
    expect(removeItemSpy).toHaveBeenCalledTimes(1);
    expect(first.settings).toEqual(DEFAULT_IMAGE_EXPORT_SETTINGS);
    expect(storedSettings()).toEqual({ showModel: false, showUserMessages: false, pathDisplay: "hidden" });
    expect(useImageExportSettings().settings).toEqual(DEFAULT_IMAGE_EXPORT_SETTINGS);

    const remounted = await mountSettings();
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="show-model-toggle"]')?.checked).toBe(true);
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="show-user-messages-toggle"]')?.checked).toBe(
      true,
    );
    expect(remounted.root.querySelector<HTMLInputElement>('[data-testid="path-display-relative"]')?.checked).toBe(
      true,
    );
  });
});
