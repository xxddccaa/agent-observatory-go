import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearInlineFontCache,
  copyPngBlob,
  downloadPngBlob,
  renderConversationImage,
  sanitizeMessageClone,
} from "../markdown/conversation-image";

afterEach(() => {
  clearInlineFontCache();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sanitizeMessageClone", () => {
  it("strips interactive UI, unwraps search marks, keeps data Mermaid SVGs, and removes external images", () => {
    const article = document.createElement("article");
    article.id = "msg-1";
    article.className = "message flash message--selected";
    article.innerHTML = `
      <header>
        <label class="message-select"><input type="checkbox" checked /></label>
        <strong class="role" data-role="assistant">assistant</strong>
        <button class="copy">Copy</button>
      </header>
      <div class="message-body">
        <p>Found <mark>keyword</mark> here</p>
        <div class="code-block-bar"><span>go</span><button class="code-copy-btn">Copy</button></div>
        <pre><code>fmt.Println("hi")</code></pre>
        <div class="mermaid-block" data-mermaid>
          <div class="mermaid-toolbar"><button>Zoom</button></div>
          <div class="mermaid-canvas">
            <img src="data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E" alt="Flow" width="400" height="200" />
          </div>
          <pre class="mermaid-source" hidden><code>flowchart LR</code></pre>
        </div>
        <img src="https://evil.example/tracker.png" alt="remote" />
      </div>
    `;

    const clean = sanitizeMessageClone(article);
    expect(clean.id).toBe("");
    expect(clean.classList.contains("flash")).toBe(false);
    expect(clean.classList.contains("message--selected")).toBe(false);
    expect(clean.querySelector("button, input, .code-block-bar, .mermaid-toolbar, mark")).toBeNull();
    expect(clean.querySelector("p")?.textContent).toBe("Found keyword here");
    expect(clean.querySelector(".export-mermaid img")?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(clean.querySelector('img[src^="https://"]')).toBeNull();
  });
});

describe("renderConversationImage", () => {
  function stubRasterizer(rectHeight = 320) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 880, rectHeight)
    );
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const setTransform = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform,
      fillRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
      cb(new Blob(["png-bytes"], { type: "image/png" }))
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
    return { drawImage, fillRect, setTransform };
  }

  it("rejects when no messages are passed", async () => {
    await expect(renderConversationImage([])).rejects.toThrow(/Select at least one message/);
  });

  it("renders a PNG blob and scales pixelRatio down to fit maxHeight", async () => {
    const { drawImage } = stubRasterizer(9000);
    const msg = document.createElement("article");
    msg.className = "message";
    msg.innerHTML = '<header><strong class="role">user</strong></header><div class="message-body"><p>Hello</p></div>';

    const rendered = await renderConversationImage([msg], {
      width: 880,
      pixelRatio: 2,
      maxHeight: 15000,
      metadata: { title: "Demo session", agent: "codex", model: "gpt-5" },
    });

    expect(rendered.blob.type).toBe("image/png");
    expect(rendered.width).toBe(880);
    expect(rendered.height).toBe(9000);
    expect(rendered.pixelRatio).toBeLessThan(2);
    expect(rendered.pixelRatio).toBeGreaterThanOrEqual(1);
    expect(drawImage).toHaveBeenCalledOnce();
  });

  it("rejects images taller than maxHeight or exceeding max canvas area", async () => {
    stubRasterizer(16000);
    const msg = document.createElement("article");
    msg.className = "message";
    msg.textContent = "Very tall";

    await expect(renderConversationImage([msg], { maxHeight: 15000 })).rejects.toThrow(/too large/i);
  });

  it("clamps pixelRatio against canvas area for wide tall exports", async () => {
    stubRasterizer(12000);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1200, 12000)
    );
    const msg = document.createElement("article");
    msg.className = "message";
    msg.textContent = "Wide and tall";

    const rendered = await renderConversationImage([msg], {
      width: 1200,
      pixelRatio: 2,
      maxHeight: 15000,
    });
    expect(rendered.width * rendered.height * rendered.pixelRatio * rendered.pixelRatio).toBeLessThanOrEqual(16_000_000);
    expect(rendered.pixelRatio).toBe(1);
  });

  it("resolves KaTeX font URLs against stylesheet href, prefers woff2, and rejects HTML SPA fallbacks", async () => {
    stubRasterizer(300);
    const capturedSvg: string[] = [];
    class CapturingImage {
      decoding = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        capturedSvg.push(decodeURIComponent(value));
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", CapturingImage);

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/assets/KaTeX_Main.woff2")) {
        return {
          ok: true,
          headers: new Headers({ "Content-Type": "font/woff2" }),
          blob: async () => new Blob(["woff2-bytes"], { type: "font/woff2" }),
        };
      }
      // Simulate SPA fallback returning index.html for a missing font.
      return {
        ok: true,
        headers: new Headers({ "Content-Type": "text/html; charset=utf-8" }),
        blob: async () => new Blob(["<!doctype html>"], { type: "text/html" }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    const fakeSheets = [
      {
        href: `${window.location.origin}/assets/HistoryDetail.css`,
        cssRules: [
          {
            cssText:
              '@font-face { font-family: "KaTeX_Main"; src: url("./KaTeX_Main.woff2") format("woff2"), url("./KaTeX_Main.woff") format("woff"), url("./KaTeX_Main.ttf") format("truetype"); }',
          },
          {
            cssText:
              '@font-face { font-family: "KaTeX_Size3"; src: url(data:font/woff2;base64,d09GMgABAAAA) format("woff2"), url("./KaTeX_Size3.woff") format("woff"), url("./KaTeX_Size3.ttf") format("truetype"); }',
          },
          {
            cssText:
              '@font-face { font-family: "MissingFont"; src: url("./missing.woff2") format("woff2"); }',
          },
        ],
      },
    ];
    const originalSheets = Object.getOwnPropertyDescriptor(document, "styleSheets");
    Object.defineProperty(document, "styleSheets", { configurable: true, get: () => fakeSheets });

    try {
      const msg = document.createElement("article");
      msg.className = "message";
      msg.innerHTML = '<div class="message-body"><span class="katex">E=mc^2</span></div>';

      await renderConversationImage([msg], { width: 880, pixelRatio: 1 });
      const fetchedUrls = fetchMock.mock.calls.map((call) => call[0]);
      // Resolved against /assets/HistoryDetail.css, NOT window.location.pathname, and skipped .woff/.ttf.
      expect(fetchedUrls).toContain(`${window.location.origin}/assets/KaTeX_Main.woff2`);
      expect(fetchedUrls).not.toContain(`${window.location.origin}/assets/KaTeX_Main.woff`);
      expect(fetchedUrls).not.toContain(`${window.location.origin}/assets/KaTeX_Main.ttf`);
      expect(fetchedUrls).not.toContain(`${window.location.origin}/assets/KaTeX_Size3.woff`);
      expect(fetchedUrls).not.toContain(`${window.location.origin}/assets/KaTeX_Size3.ttf`);

      const svg = capturedSvg[0] ?? "";
      expect(svg).toContain("KaTeX_Main");
      expect(svg).toContain("KaTeX_Size3");
      expect(svg).toContain("data:font/woff2;base64,d09GMgABAAAA");
      expect(svg).not.toContain("KaTeX_Size3.woff");
      expect(svg).not.toContain("MissingFont");
      expect(svg).not.toContain("data:text/html");
    } finally {
      if (originalSheets) Object.defineProperty(document, "styleSheets", originalSheets);
      else Reflect.deleteProperty(document, "styleSheets");
    }
  });
});

describe("copyPngBlob and downloadPngBlob", () => {
  it("writes image/png to clipboard and throws when ClipboardItem is missing", async () => {
    const blob = new Blob(["png"], { type: "image/png" });
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("ClipboardItem", class {
      constructor(readonly items: Record<string, Blob>) {}
    });

    await copyPngBlob(blob, { write });
    expect(write).toHaveBeenCalledOnce();

    vi.stubGlobal("ClipboardItem", undefined);
    await expect(copyPngBlob(blob, { write })).rejects.toThrow(/unavailable/i);
  });

  it("triggers a download link and revokes the object URL", () => {
    vi.useFakeTimers();
    const createUrl = vi.fn().mockReturnValue("blob:fake-png");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    downloadPngBlob(new Blob(["png"], { type: "image/png" }), "conversation-sample");
    expect(createUrl).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(revokeUrl).toHaveBeenCalledWith("blob:fake-png");
    vi.useRealTimers();
  });
});
