import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildExportCard,
  buildSelectionMessageElements,
  clearInlineFontCache,
  copyPngBlob,
  downloadPngBlob,
  renderConversationImage,
  sanitizeMessageClone,
} from "../markdown/conversation-image";
import { renderMarkdown } from "../markdown/render";
import {
  formatExportCwd,
  sanitizeExportPathText,
} from "../utils/image-export-settings";

afterEach(() => {
  clearInlineFontCache();
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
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

  it("still revokes the captured object URL when global URL.revokeObjectURL is removed before the timer fires", () => {
    vi.useFakeTimers();
    try {
      const createUrl = vi.fn().mockReturnValue("blob:captured-png");
      const revokeUrl = vi.fn();
      vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

      downloadPngBlob(new Blob(["png"], { type: "image/png" }), "conversation-sample");
      expect(createUrl).toHaveBeenCalledOnce();
      expect(click).toHaveBeenCalledOnce();

      vi.unstubAllGlobals();
      expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
      expect(revokeUrl).toHaveBeenCalledWith("blob:captured-png");
    } finally {
      vi.useRealTimers();
    }
  });

  it("downloads safely when URL.revokeObjectURL is missing or not callable", () => {
    vi.useFakeTimers();
    try {
      const createUrl = vi.fn().mockReturnValue("blob:no-revoke");
      vi.stubGlobal("URL", { createObjectURL: createUrl });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

      expect(() =>
        downloadPngBlob(new Blob(["png"], { type: "image/png" }), "conversation-sample")
      ).not.toThrow();
      expect(createUrl).toHaveBeenCalledOnce();
      expect(click).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);

      vi.stubGlobal("URL", { createObjectURL: createUrl, revokeObjectURL: "not-a-function" });
      expect(() =>
        downloadPngBlob(new Blob(["png"], { type: "image/png" }), "conversation-sample")
      ).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
      expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("image export path sanitization", () => {
  it("formats header cwd for relative, absolute and hidden modes", () => {
    expect(formatExportCwd("/workspace/demo", "relative")).toBe("demo");
    expect(formatExportCwd("/Users/alice/projects/demo", "relative")).toBe("~/projects/demo");
    expect(formatExportCwd("/home/alice/projects/demo/", "relative")).toBe("~/projects/demo");
    expect(formatExportCwd("C:\\Users\\alice\\projects\\demo", "relative")).toBe("~/projects/demo");
    expect(formatExportCwd("/workspace/demo", "absolute")).toBe("/workspace/demo");
    expect(formatExportCwd("/workspace/demo", "hidden")).toBe("");
    expect(formatExportCwd(null, "relative")).toBe("");
    expect(formatExportCwd("", "relative")).toBe("");
  });

  it("relativizes cwd prefixes and folds host home paths without touching URLs", () => {
    const cwd = "/workspace/demo";
    expect(sanitizeExportPathText("Open /workspace/demo/frontend/src/App.vue now", cwd, "relative")).toBe(
      "Open frontend/src/App.vue now",
    );
    expect(sanitizeExportPathText("cwd /workspace/demo", cwd, "relative")).toBe("cwd demo");
    expect(sanitizeExportPathText("see /Users/alice/notes/todo.md", cwd, "relative")).toBe(
      "see ~/notes/todo.md",
    );
    expect(sanitizeExportPathText("read /home/bob/config.yml", cwd, "relative")).toBe("read ~/config.yml");
    expect(sanitizeExportPathText("win C:\\Users\\alice\\proj\\main.go", cwd, "relative")).toBe(
      "win ~/proj\\main.go",
    );
    expect(
      sanitizeExportPathText("win cwd C:\\Users\\alice\\proj\\src\\main.go", "C:\\Users\\alice\\proj", "relative"),
    ).toBe("win cwd src\\main.go");
    expect(sanitizeExportPathText("cwd C:\\Users\\alice\\proj", "C:\\Users\\alice\\proj", "relative")).toBe(
      "cwd proj",
    );
    expect(sanitizeExportPathText("/Users/alice/proj/frontend/a.ts", "/Users/alice/proj", "relative")).toBe(
      "frontend/a.ts",
    );
    expect(sanitizeExportPathText("/Users/alice/other/b.ts", "/Users/alice/proj", "relative")).toBe(
      "~/other/b.ts",
    );
    expect(sanitizeExportPathText("https://example.com/Users/alice/proj?file=/workspace/demo/a.ts", cwd, "relative")).toBe(
      "https://example.com/Users/alice/proj?file=/workspace/demo/a.ts",
    );
    expect(sanitizeExportPathText("http://localhost:8080/workspace/demo", cwd, "relative")).toBe(
      "http://localhost:8080/workspace/demo",
    );
    expect(sanitizeExportPathText("Open /workspace/demo/frontend/src/App.vue", cwd, "absolute")).toBe(
      "Open /workspace/demo/frontend/src/App.vue",
    );
  });

  it("hides paths in hidden mode while preserving prose and URLs", () => {
    const cwd = "/workspace/demo";
    expect(sanitizeExportPathText("Open /workspace/demo/frontend/src/App.vue now", cwd, "hidden")).toBe(
      "Open [path] now",
    );
    expect(
      sanitizeExportPathText("read /home/bob/.ssh/config or C:\\Users\\bob\\secret.txt", cwd, "hidden"),
    ).toBe("read [path] or [path]");
    expect(
      sanitizeExportPathText("see https://example.com/workspace/demo/frontend?q=/Users/bob", cwd, "hidden"),
    ).toBe("see https://example.com/workspace/demo/frontend?q=/Users/bob");
    expect(sanitizeExportPathText("1/2 and/or A/B testing", cwd, "hidden")).toBe("1/2 and/or A/B testing");
    expect(sanitizeExportPathText("~/notes.md", cwd, "hidden")).toBe("[path]");
  });

  it("hides quoted, spaced, Windows and Unicode paths without leaking trailing segments", () => {
    const cwd = "/Users/alice/project";
    expect(sanitizeExportPathText('Open "/Users/alice/project/My Docs/secret.ts" now', cwd, "hidden")).toBe(
      'Open "[path]" now',
    );
    expect(sanitizeExportPathText('Open "/Users/alice/project/My Docs/secret.ts" now', cwd, "relative")).toBe(
      'Open "My Docs/secret.ts" now',
    );
    expect(sanitizeExportPathText("Open /Users/alice/project/My Docs/secret.ts now", cwd, "hidden")).toBe(
      "Open [path] now",
    );
    expect(sanitizeExportPathText("Open /Users/alice/project/My Docs/secret.ts now", cwd, "relative")).toBe(
      "Open My Docs/secret.ts now",
    );
    expect(
      sanitizeExportPathText('Open "C:\\Users\\alice\\My Docs\\secret.ts" now', "C:\\Users\\alice\\proj", "hidden"),
    ).toBe('Open "[path]" now');
    expect(
      sanitizeExportPathText("Open C:\\Users\\alice\\My Docs\\secret.ts now", "C:\\Users\\alice\\proj", "hidden"),
    ).toBe("Open [path] now");
    expect(
      sanitizeExportPathText(
        'Open "C:\\Users\\alice\\My Docs\\secret.ts" now',
        "C:\\Users\\alice\\My Docs",
        "relative",
      ),
    ).toBe('Open "secret.ts" now');
    expect(sanitizeExportPathText("Open /Users/alice/work/研发/机密.ts now", cwd, "hidden")).toBe(
      "Open [path] now",
    );
    expect(sanitizeExportPathText("Open /Users/alice/work/研发/机密.ts now", cwd, "relative")).toBe(
      "Open ~/work/研发/机密.ts now",
    );
    expect(sanitizeExportPathText("read /Users/alice/work/研发/机密.ts.", cwd, "hidden")).toBe("read [path].");
    expect(sanitizeExportPathText("don't hide '/Users/alice/work/研发/机密.ts' now", cwd, "hidden")).toBe(
      "don't hide '[path]' now",
    );
    expect(
      sanitizeExportPathText('Open "/Users/alice/My Very Long Docs/secret.ts" now', cwd, "hidden"),
    ).toBe('Open "[path]" now');
  });

  it("keeps adjacent prose and URLs intact around quoted, spaced and Unicode paths", () => {
    const cwd = "/Users/alice/project";
    const url = "https://example.com/Users/alice/project/a.ts?next=/Users/alice/My%20Docs";
    expect(
      sanitizeExportPathText(
        `Open /workspace/demo/a.ts, read "C:\\Users\\alice\\My Docs\\secret.ts", then visit ${url}`,
        cwd,
        "hidden",
      ),
    ).toBe(`Open [path], read "[path]", then visit ${url}`);
    expect(
      sanitizeExportPathText(
        `See "https://example.com/Users/alice/My%20Docs/a.ts" and /Users/alice/work/研发/机密.ts`,
        cwd,
        "hidden",
      ),
    ).toBe(`See "https://example.com/Users/alice/My%20Docs/a.ts" and [path]`);
  });

  it("matches multi-word cwd prefixes before generic hidden patterns for POSIX and Windows", () => {
    const posixCwd = "/Users/alice/My Very Long Docs";
    expect(
      sanitizeExportPathText("Open /Users/alice/My Very Long Docs/src/secret.ts now", posixCwd, "hidden"),
    ).toBe("Open [path] now");
    expect(sanitizeExportPathText("cwd /Users/alice/My Very Long Docs done", posixCwd, "hidden")).toBe(
      "cwd [path] done",
    );
    expect(
      sanitizeExportPathText("Open /Users/alice/My Very Long Docs/My Sub Docs/secret.ts now", posixCwd, "hidden"),
    ).toBe("Open [path] now");
    expect(
      sanitizeExportPathText("cwd /Users/alice/My Very Long Docs/src/secret.ts", posixCwd, "relative"),
    ).toBe("cwd src/secret.ts");
    expect(
      sanitizeExportPathText(
        "See https://example.com/Users/alice/My Very Long Docs/src/secret.ts and /Users/alice/My Very Long Docs/a.ts",
        posixCwd,
        "hidden",
      ),
    ).toBe("See https://example.com/Users/alice/My Very Long Docs/src/secret.ts and [path]");

    const windowsCwd = "C:\\Users\\alice\\My Very Long Docs";
    expect(
      sanitizeExportPathText("Open C:\\Users\\alice\\My Very Long Docs\\src\\secret.ts now", windowsCwd, "hidden"),
    ).toBe("Open [path] now");
    expect(sanitizeExportPathText("cwd C:\\Users\\alice\\My Very Long Docs done", windowsCwd, "hidden")).toBe(
      "cwd [path] done",
    );
    expect(
      sanitizeExportPathText(
        "cwd C:\\Users\\alice\\My Very Long Docs\\src\\secret.ts",
        windowsCwd,
        "relative",
      ),
    ).toBe("cwd src\\secret.ts");
  });

  it("stops unquoted spaced paths at prose, commands and pipes while keeping spaced directories", () => {
    const cwd = "/workspace/demo";
    expect(sanitizeExportPathText("Compare /tmp/a with src/main.ts and report.", cwd, "hidden")).toBe(
      "Compare [path] with src/main.ts and report.",
    );
    expect(sanitizeExportPathText("cat /tmp/a | grep src/main.ts", cwd, "hidden")).toBe(
      "cat [path] | grep src/main.ts",
    );
    expect(
      sanitizeExportPathText("Compare /tmp/a with src/main.ts and /var/b with lib/util.ts.", cwd, "hidden"),
    ).toBe("Compare [path] with src/main.ts and [path] with lib/util.ts.");
    expect(
      sanitizeExportPathText(
        "Compare /workspace/demo/a with src/main.ts and read /workspace/demo/My Docs/secret.ts.",
        cwd,
        "hidden",
      ),
    ).toBe("Compare [path] with src/main.ts and read [path].");
    expect(
      sanitizeExportPathText("cat /workspace/demo/My Docs/secret.ts | grep main", cwd, "hidden"),
    ).toBe("cat [path] | grep main");
    expect(
      sanitizeExportPathText(
        "Compare C:\\tmp\\a with src\\main.cs and type C:\\Users\\alice\\My Docs\\secret.ts | findstr main",
        "C:\\Users\\alice\\proj",
        "hidden",
      ),
    ).toBe("Compare [path] with src\\main.cs and type [path] | findstr main");
    expect(
      sanitizeExportPathText("cp /tmp/app/a.ts src/main.ts && echo done", "/tmp/app", "hidden"),
    ).toBe("cp [path] src/main.ts && echo done");
    expect(sanitizeExportPathText("diff /tmp/a ./src/main.ts", "/tmp/app", "hidden")).toBe(
      "diff [path] ./src/main.ts",
    );
    expect(
      sanitizeExportPathText("cp /tmp/app/foo src/main.ts && echo done", "/tmp/app", "hidden"),
    ).toBe("cp [path] src/main.ts && echo done");
    expect(
      sanitizeExportPathText("cp /tmp/app/a.ts /tmp/other/b.ts && echo done", "/tmp/app", "hidden"),
    ).toBe("cp [path] [path] && echo done");
    expect(sanitizeExportPathText("cat /tmp/My Docs/secret.ts | grep main", "/tmp/app", "hidden")).toBe(
      "cat [path] | grep main",
    );
  });

  it("treats backslash-escaped spaces as part of POSIX paths with or without cwd", () => {
    const cwd = "/tmp/app";
    const path = "/tmp/app/My\\ Docs/secret.ts";
    expect(sanitizeExportPathText(`cat ${path} | grep main`, cwd, "hidden")).toBe("cat [path] | grep main");
    expect(sanitizeExportPathText(`cat ${path} | grep main`, null, "hidden")).toBe("cat [path] | grep main");
    expect(
      sanitizeExportPathText("cat /tmp/app/my\\ docs/secret.ts | grep main", cwd, "hidden"),
    ).toBe("cat [path] | grep main");
    expect(
      sanitizeExportPathText("cat /tmp/app/MY\\ DOCS/secret.ts | grep main", null, "hidden"),
    ).toBe("cat [path] | grep main");
    expect(
      sanitizeExportPathText("cat /tmp/app/My\\ Very\\ Long\\ Docs/secret.ts && echo done", cwd, "hidden"),
    ).toBe("cat [path] && echo done");
    expect(
      sanitizeExportPathText("cp /tmp/app/My\\ Docs/a.ts src/main.ts && echo done", cwd, "hidden"),
    ).toBe("cp [path] src/main.ts && echo done");
    expect(
      sanitizeExportPathText(
        "See https://example.com/tmp/app/My%20Docs/a.ts and /tmp/app/My\\ Docs/secret.ts | grep main",
        cwd,
        "hidden",
      ),
    ).toBe("See https://example.com/tmp/app/My%20Docs/a.ts and [path] | grep main");
    expect(sanitizeExportPathText(path, cwd, "relative")).toBe("My\\ Docs/secret.ts");
  });

  it("keeps Windows directory words case-sensitive while cwd prefixes stay case-insensitive", () => {
    const cwd = "C:\\tmp\\app";
    expect(
      sanitizeExportPathText("copy C:\\tmp\\app\\foo src\\main.cs && echo done", cwd, "hidden"),
    ).toBe("copy [path] src\\main.cs && echo done");
    expect(
      sanitizeExportPathText("copy C:\\tmp\\app\\foo src\\main.cs && echo done", null, "hidden"),
    ).toBe("copy [path] src\\main.cs && echo done");
    expect(
      sanitizeExportPathText("Compare C:\\tmp\\app\\foo with src\\main.cs and report.", cwd, "hidden"),
    ).toBe("Compare [path] with src\\main.cs and report.");
    expect(
      sanitizeExportPathText("Compare C:\\tmp\\app\\foo with src\\main.cs and report.", null, "hidden"),
    ).toBe("Compare [path] with src\\main.cs and report.");
    expect(
      sanitizeExportPathText("copy c:\\TMP\\APP\\foo src\\main.cs && echo done", cwd, "hidden"),
    ).toBe("copy [path] src\\main.cs && echo done");
    expect(
      sanitizeExportPathText("copy C:\\tmp\\app\\My Docs\\secret.ts && echo done", cwd, "hidden"),
    ).toBe("copy [path] && echo done");
  });

  it("keeps trailing Windows separators inside the cwd child path", () => {
    const cwd = "C:\\tmp\\app";
    const spacedTarget = "copy C:\\tmp\\app\\src\\ D:\\dest\\foo";
    const targetArg = "copy C:\\tmp\\app\\src\\ target.txt";
    expect(sanitizeExportPathText(spacedTarget, cwd, "hidden")).toBe("copy [path] [path]");
    expect(sanitizeExportPathText(spacedTarget, null, "hidden")).toBe("copy [path] [path]");
    expect(sanitizeExportPathText(targetArg, cwd, "hidden")).toBe("copy [path] target.txt");
    expect(sanitizeExportPathText(targetArg, null, "hidden")).toBe("copy [path] target.txt");
    expect(sanitizeExportPathText("copy C:\\tmp\\app\\src\\", cwd, "hidden")).toBe("copy [path]");
    expect(sanitizeExportPathText("copy C:\\tmp\\app\\src\\main.cs", cwd, "hidden")).toBe("copy [path]");
  });

  it("uses Windows rules for backslash home-relative paths and escapes POSIX home paths", () => {
    const windowsCwd = "C:\\tmp\\app";
    const spacedTarget = "Copy-Item ~\\src\\ D:\\Users\\alice\\secret.txt";
    const targetArg = "Copy-Item ~\\src\\ target.txt";
    for (const cwd of [windowsCwd, null]) {
      expect(sanitizeExportPathText(spacedTarget, cwd, "hidden")).toBe("Copy-Item [path] [path]");
      expect(sanitizeExportPathText(targetArg, cwd, "hidden")).toBe("Copy-Item [path] target.txt");
    }
    expect(
      sanitizeExportPathText("Copy-Item ~\\My Docs\\secret.txt D:\\dest\\out.txt", windowsCwd, "hidden"),
    ).toBe("Copy-Item [path] [path]");
    for (const cwd of ["/tmp/app", null]) {
      expect(sanitizeExportPathText("cp ~/My\\ Docs/secret.ts /tmp/target.ts", cwd, "hidden")).toBe(
        "cp [path] [path]",
      );
    }
  });
});

describe("sanitizeMessageClone path privacy", () => {
  it("sanitizes text nodes while preserving code highlight spans, DOM structure and URLs", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <p>Open /workspace/demo/frontend/src/App.vue and https://example.com/workspace/demo/docs</p>
        <pre><code><span class="token">/workspace/demo/internal/main.go</span></code></pre>
        <p>Home /Users/alice/notes.md</p>
      </div>
    `;

    const relative = sanitizeMessageClone(article, { pathDisplay: "relative", cwd: "/workspace/demo" });
    expect(relative.querySelectorAll("p")[0].textContent).toBe(
      "Open frontend/src/App.vue and https://example.com/workspace/demo/docs",
    );
    expect(relative.querySelector("code .token")?.textContent).toBe("internal/main.go");
    expect(relative.querySelector("code span.token")).not.toBeNull();
    expect(relative.querySelectorAll("p")[1].textContent).toBe("Home ~/notes.md");

    const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd: "/workspace/demo" });
    expect(hidden.querySelectorAll("p")[0].textContent).toBe(
      "Open [path] and https://example.com/workspace/demo/docs",
    );
    expect(hidden.querySelector("code .token")?.textContent).toBe("[path]");
    expect(hidden.querySelectorAll("p")[1].textContent).toBe("Home [path]");

    const untouched = sanitizeMessageClone(article, { pathDisplay: "absolute", cwd: "/workspace/demo" });
    expect(untouched.querySelectorAll("p")[0].textContent).toContain("/workspace/demo/frontend/src/App.vue");
    expect(sanitizeMessageClone(article).querySelector("code .token")?.textContent).toBe(
      "/workspace/demo/internal/main.go",
    );
  });

  it("hides multi-word cwd paths in message bodies for POSIX and Windows", () => {
    const posixCwd = "/Users/alice/My Very Long Docs";
    const posix = document.createElement("article");
    posix.className = "message";
    posix.innerHTML = `
      <div class="message-body">
        <p>Open ${posixCwd}/src/secret.ts and https://example.com/Users/alice/My%20Very%20Long%20Docs/a.ts</p>
        <pre><code><span class="token">${posixCwd}</span></code></pre>
      </div>
    `;
    const hiddenPosix = sanitizeMessageClone(posix, { pathDisplay: "hidden", cwd: posixCwd });
    expect(hiddenPosix.querySelectorAll("p")[0].textContent).toBe(
      "Open [path] and https://example.com/Users/alice/My%20Very%20Long%20Docs/a.ts",
    );
    expect(hiddenPosix.querySelector("code .token")?.textContent).toBe("[path]");

    const windowsCwd = "C:\\Users\\alice\\My Very Long Docs";
    const windows = document.createElement("article");
    windows.className = "message";
    windows.innerHTML = `
      <div class="message-body">
        <p>Open ${windowsCwd}\\src\\secret.ts</p>
      </div>
    `;
    const hiddenWindows = sanitizeMessageClone(windows, { pathDisplay: "hidden", cwd: windowsCwd });
    expect(hiddenWindows.querySelector("p")?.textContent).toBe("Open [path]");
  });

  it("hides escaped-space POSIX paths in message bodies and code blocks with or without cwd", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <p>Run cat /tmp/app/My\\ Docs/secret.ts | grep main</p>
        <pre><code><span class="token">/tmp/app/My\\</span><span class="token"> Docs/secret.ts</span> | grep main</code></pre>
      </div>
    `;
    for (const cwd of ["/tmp/app", null]) {
      const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
      expect(hidden.querySelector("p")?.textContent).toBe("Run cat [path] | grep main");
      expect(hidden.querySelector("pre code")?.textContent).toBe("[path] | grep main");
      expect(hidden.querySelectorAll("pre code span")).toHaveLength(2);
    }
  });

  it("keeps Windows target arguments separate in message bodies with or without cwd", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <p>copy C:\\tmp\\app\\foo src\\main.cs && echo done</p>
        <pre><code>Compare C:\\tmp\\app\\foo with src\\main.cs and report.</code></pre>
      </div>
    `;
    for (const cwd of ["C:\\tmp\\app", null]) {
      const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
      expect(hidden.querySelectorAll("p")[0].textContent).toBe("copy [path] src\\main.cs && echo done");
      expect(hidden.querySelector("pre code")?.textContent).toBe(
        "Compare [path] with src\\main.cs and report.",
      );
    }
  });

  it("hides trailing-separator Windows cwd children without swallowing following arguments", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <p>copy C:\\tmp\\app\\src\\ D:\\dest\\foo</p>
        <pre><code>copy C:\\tmp\\app\\src\\ target.txt</code></pre>
      </div>
    `;
    for (const cwd of ["C:\\tmp\\app", null]) {
      const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
      expect(hidden.querySelector("p")?.textContent).toBe("copy [path] [path]");
      expect(hidden.querySelector("pre code")?.textContent).toBe("copy [path] target.txt");
    }
  });

  it("hides backslash home-relative Windows children without swallowing following arguments", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <p>Copy-Item ~\\src\\ D:\\Users\\alice\\secret.txt</p>
        <pre><code>Copy-Item ~\\src\\ target.txt</code></pre>
      </div>
    `;
    for (const cwd of ["C:\\tmp\\app", null]) {
      const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
      expect(hidden.querySelector("p")?.textContent).toBe("Copy-Item [path] [path]");
      expect(hidden.querySelector("pre code")?.textContent).toBe("Copy-Item [path] target.txt");
    }
  });

  it("matches paths across real search-highlight marks and leaves highlighted URLs untouched", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        ${renderMarkdown("Open /Users/alice/project/a.ts", "alice")}
        ${renderMarkdown("See https://example.com/Users/alice/project/a.ts now", "alice")}
      </div>
    `;
    const cwd = "/Users/alice/project";
    const urlText = "See https://example.com/Users/alice/project/a.ts now";
    expect(article.querySelectorAll("mark")).toHaveLength(2);

    const relative = sanitizeMessageClone(article, { pathDisplay: "relative", cwd });
    expect(relative.querySelector("mark")).toBeNull();
    expect(relative.querySelectorAll("p")[0].textContent).toBe("Open a.ts");
    expect(relative.querySelectorAll("p")[1].textContent).toBe(urlText);
    expect(relative.querySelectorAll("p")[1].querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/Users/alice/project/a.ts",
    );

    const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
    expect(hidden.querySelector("mark")).toBeNull();
    expect(hidden.querySelectorAll("p")[0].textContent).toBe("Open [path]");
    expect(hidden.querySelectorAll("p")[1].textContent).toBe(urlText);
    expect(hidden.querySelectorAll("p")[1].querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/Users/alice/project/a.ts",
    );
  });

  it("matches paths and URLs spanning inline code highlight spans without crossing blocks", () => {
    const article = document.createElement("article");
    article.className = "message";
    article.innerHTML = `
      <div class="message-body">
        <pre><code><span class="token">/Users/</span><span class="token">alice</span><span class="token">/project/a.ts</span></code></pre>
        <pre><code><span class="token">https://example.com/Users/</span><span class="token">alice</span><span class="token">/project/a.ts</span></code></pre>
        <p>/Users/alice/</p>
        <p>project/a.ts</p>
      </div>
    `;
    const cwd = "/Users/alice/project";
    const url = "https://example.com/Users/alice/project/a.ts";

    const relative = sanitizeMessageClone(article, { pathDisplay: "relative", cwd });
    const relativeCodes = relative.querySelectorAll("code");
    expect(relativeCodes[0].querySelectorAll("span")).toHaveLength(3);
    expect(relativeCodes[0].textContent).toBe("a.ts");
    expect(relativeCodes[1].querySelectorAll("span")).toHaveLength(3);
    expect(relativeCodes[1].textContent).toBe(url);
    expect(relative.querySelectorAll("p")[0].textContent).toBe("~/");
    expect(relative.querySelectorAll("p")[1].textContent).toBe("project/a.ts");

    const hidden = sanitizeMessageClone(article, { pathDisplay: "hidden", cwd });
    const hiddenCodes = hidden.querySelectorAll("code");
    expect(hiddenCodes[0].querySelectorAll("span")).toHaveLength(3);
    expect(hiddenCodes[0].textContent).toBe("[path]");
    expect(hiddenCodes[1].querySelectorAll("span")).toHaveLength(3);
    expect(hiddenCodes[1].textContent).toBe(url);
    expect(hidden.querySelectorAll("p")[0].textContent).toBe("[path]");
    expect(hidden.querySelectorAll("p")[1].textContent).toBe("project/a.ts");
  });
});

describe("buildExportCard privacy options", () => {
  const metadata = {
    title: "Secret user prompt",
    agent: "codex",
    model: "gpt-5-codex",
    cwd: "/workspace/demo",
    threadId: "thread-1234567890abcdef",
    timestamp: "2026-08-27T10:00:00Z",
  };

  function messageElement() {
    const msg = document.createElement("article");
    msg.className = "message";
    msg.setAttribute("data-role", "assistant");
    msg.innerHTML = `
      <header><strong class="role" data-role="assistant">assistant</strong></header>
      <div class="message-body">
        <p>Editing /workspace/demo/frontend/src/App.vue</p>
        <pre><code><span>/workspace/demo/README.md</span></code></pre>
      </div>
    `;
    return msg;
  }

  it("hides the model, replaces prompt-derived titles, and relativizes header and body paths", () => {
    const card = buildExportCard([messageElement()], {
      metadata,
      showModel: false,
      hideTitle: true,
      pathDisplay: "relative",
    });
    const headerText = card.querySelector(".export-header")?.textContent ?? "";
    expect(card.querySelector(".export-title")?.textContent).toBe("Assistant response");
    expect(headerText).not.toContain("Secret user prompt");
    expect(headerText).not.toContain("gpt-5-codex");
    expect(headerText).toContain("demo");
    expect(headerText).not.toContain("/workspace/demo");
    const messages = card.querySelector(".export-messages");
    expect(messages?.textContent).toContain("Editing frontend/src/App.vue");
    expect(messages?.textContent).not.toContain("/workspace/demo");
    expect(messages?.querySelector("code span")?.textContent).toBe("README.md");
  });

  it("omits the header cwd and hides body paths in hidden mode", () => {
    const card = buildExportCard([messageElement()], {
      metadata,
      pathDisplay: "hidden",
      cwd: "/workspace/demo",
    });
    const headerText = card.querySelector(".export-header")?.textContent ?? "";
    expect(headerText).toContain("Secret user prompt");
    expect(headerText).not.toContain("/workspace/demo");
    expect(headerText).not.toMatch(/\bdemo\b/);
    const messages = card.querySelector(".export-messages");
    expect(messages?.textContent).not.toContain("frontend/src/App.vue");
    expect(messages?.textContent).toContain("[path]");
  });

  it("sanitizes visible titles in relative, hidden and absolute modes while keeping hideTitle priority", () => {
    const titleMetadata = {
      ...metadata,
      title: "Open /Users/alice/project/a.ts then read /Users/alice/notes/todo.md",
      cwd: "/Users/alice/project",
    };

    const absolute = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "absolute" });
    expect(absolute.querySelector(".export-title")?.textContent).toBe(titleMetadata.title);

    const relative = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "relative" });
    expect(relative.querySelector(".export-title")?.textContent).toBe("Open a.ts then read ~/notes/todo.md");
    expect(relative.querySelector(".export-header")?.textContent).not.toContain("/Users/alice/project");

    const hidden = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "hidden" });
    expect(hidden.querySelector(".export-title")?.textContent).toBe("Open [path] then read [path]");
    expect(hidden.querySelector(".export-header")?.textContent).not.toContain("/Users/alice");

    const overridden = buildExportCard([messageElement()], {
      metadata: titleMetadata,
      pathDisplay: "hidden",
      hideTitle: true,
    });
    expect(overridden.querySelector(".export-title")?.textContent).toBe("Assistant response");
  });

  it("preserves URLs in visible titles across path display modes", () => {
    const titleMetadata = {
      ...metadata,
      title: "See https://example.com/Users/alice/project/a.ts and /Users/alice/project/b.ts",
      cwd: "/Users/alice/project",
    };

    const absolute = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "absolute" });
    expect(absolute.querySelector(".export-title")?.textContent).toBe(titleMetadata.title);

    const relative = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "relative" });
    expect(relative.querySelector(".export-title")?.textContent).toBe(
      "See https://example.com/Users/alice/project/a.ts and b.ts",
    );

    const hidden = buildExportCard([messageElement()], { metadata: titleMetadata, pathDisplay: "hidden" });
    expect(hidden.querySelector(".export-title")?.textContent).toBe(
      "See https://example.com/Users/alice/project/a.ts and [path]",
    );
  });

  it("sanitizes multi-word cwd paths in visible titles for POSIX and Windows", () => {
    const posixCwd = "/Users/alice/My Very Long Docs";
    const posixCard = buildExportCard([messageElement()], {
      metadata: {
        ...metadata,
        title: `Open ${posixCwd}/src/secret.ts`,
        cwd: posixCwd,
      },
      pathDisplay: "hidden",
    });
    expect(posixCard.querySelector(".export-title")?.textContent).toBe("Open [path]");
    expect(posixCard.querySelector(".export-header")?.textContent).not.toContain("My Very Long Docs");

    const windowsCwd = "C:\\Users\\alice\\My Very Long Docs";
    const windowsCard = buildExportCard([messageElement()], {
      metadata: {
        ...metadata,
        title: `Open ${windowsCwd}\\src\\secret.ts`,
        cwd: windowsCwd,
      },
      pathDisplay: "hidden",
    });
    expect(windowsCard.querySelector(".export-title")?.textContent).toBe("Open [path]");
    expect(windowsCard.querySelector(".export-header")?.textContent).not.toContain("My Very Long Docs");
  });

  it("sanitizes escaped-space POSIX and Windows path titles with or without cwd", () => {
    const escapedTitle = "cat /tmp/app/My\\ Docs/secret.ts | grep main";
    for (const cwd of ["/tmp/app", null]) {
      const card = buildExportCard([messageElement()], {
        metadata: { ...metadata, title: escapedTitle, cwd },
        pathDisplay: "hidden",
      });
      expect(card.querySelector(".export-title")?.textContent).toBe("cat [path] | grep main");
    }

    const windowsTitle = "copy C:\\tmp\\app\\foo src\\main.cs && echo done";
    for (const cwd of ["C:\\tmp\\app", null]) {
      const card = buildExportCard([messageElement()], {
        metadata: { ...metadata, title: windowsTitle, cwd },
        pathDisplay: "hidden",
      });
      expect(card.querySelector(".export-title")?.textContent).toBe(
        "copy [path] src\\main.cs && echo done",
      );
    }
  });

  it("sanitizes backslash home-relative Windows path titles with or without cwd", () => {
    const title = "Copy-Item ~\\src\\ D:\\Users\\alice\\secret.txt";
    for (const cwd of ["C:\\tmp\\app", null]) {
      const card = buildExportCard([messageElement()], {
        metadata: { ...metadata, title, cwd },
        pathDisplay: "hidden",
      });
      expect(card.querySelector(".export-title")?.textContent).toBe("Copy-Item [path] [path]");
    }
  });
});

describe("buildSelectionMessageElements", () => {
  function fixture() {
    const root = document.createElement("div");
    root.innerHTML = `
      <article class="message" id="msg-user-1" data-role="user">
        <header><strong class="role" data-role="user">user</strong></header>
        <div class="message-body"><p>User asks about <strong>alpha beta</strong> details</p></div>
      </article>
      <article class="message" id="msg-assistant-1" data-role="assistant">
        <header><strong class="role" data-role="assistant">assistant</strong></header>
        <div class="message-body">
          <pre><code class="language-go"><span class="tok">const value = 42;</span></code></pre>
          <ul><li>first item</li><li>second item</li></ul>
          <blockquote><p>quoted text</p></blockquote>
          <table><tbody><tr><td>cell A</td><td>cell B</td></tr></tbody></table>
        </div>
      </article>
      <article class="message" id="msg-plain-1" data-role="tool">
        <header><strong class="role" data-role="tool">tool</strong></header>
        <pre>plain text output</pre>
      </article>
    `;
    document.body.append(root);
    return root;
  }

  function selectText(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  }

  it("captures partial plain-text <pre> selections in a synthetic message", () => {
    const root = fixture();
    const plain = root.querySelector("#msg-plain-1")!;
    const text = plain.querySelector("pre")!.firstChild!;
    const selection = selectText(text, 6, text, 10);
    const elements = buildSelectionMessageElements(selection, root);
    expect(elements).toHaveLength(1);
    expect(elements[0].getAttribute("data-role")).toBe("tool");
    expect(elements[0].querySelector(".role")?.textContent).toBe("tool");
    expect(elements[0].querySelector("pre")?.textContent).toBe("text");
    expect(elements[0].querySelector(".message-body")).toBeNull();
  });

  it("restores <pre><code> wrappers and highlight spans for code selections", () => {
    const root = fixture();
    const assistant = root.querySelector("#msg-assistant-1")!;
    const codeText = assistant.querySelector(".tok")!.firstChild!;
    const selection = selectText(codeText, 6, codeText, 11);
    const elements = buildSelectionMessageElements(selection, root);
    expect(elements).toHaveLength(1);
    expect(elements[0].getAttribute("data-role")).toBe("assistant");
    expect(elements[0].querySelector(".message-body")).not.toBeNull();
    expect(elements[0].querySelector("pre code.language-go span.tok")?.textContent).toBe("value");
  });

  it("restores <li> wrappers for single and multi-item list selections", () => {
    const root = fixture();
    const assistant = root.querySelector("#msg-assistant-1")!;
    const items = assistant.querySelectorAll("li");
    const single = selectText(items[0].firstChild!, 6, items[0].firstChild!, 10);
    const singleElements = buildSelectionMessageElements(single, root);
    expect(singleElements).toHaveLength(1);
    expect(singleElements[0].querySelector("ul li")?.textContent).toBe("item");

    const multi = selectText(items[0].firstChild!, 0, items[1].firstChild!, 6);
    const multiElements = buildSelectionMessageElements(multi, root);
    expect(multiElements).toHaveLength(1);
    const listItems = [...multiElements[0].querySelectorAll("li")].map((item) => item.textContent);
    expect(listItems).toEqual(["first item", "second"]);
    expect(multiElements[0].querySelector("ul")).not.toBeNull();
  });

  it("restores <blockquote> and <table> wrappers for nested selections", () => {
    const root = fixture();
    const assistant = root.querySelector("#msg-assistant-1")!;
    const quoteText = assistant.querySelector("blockquote p")!.firstChild!;
    const blockquoteSelection = selectText(quoteText, 0, quoteText, 6);
    const blockquoteElements = buildSelectionMessageElements(blockquoteSelection, root);
    expect(blockquoteElements).toHaveLength(1);
    expect(blockquoteElements[0].querySelector("blockquote p")?.textContent).toBe("quoted");

    const cells = assistant.querySelectorAll("td");
    const singleCell = selectText(cells[0].firstChild!, 0, cells[0].firstChild!, 4);
    const singleCellElements = buildSelectionMessageElements(singleCell, root);
    expect(singleCellElements).toHaveLength(1);
    expect(singleCellElements[0].querySelector("table tbody tr td")?.textContent).toBe("cell");

    const multiCell = selectText(cells[0].firstChild!, 0, cells[1].firstChild!, 4);
    const multiCellElements = buildSelectionMessageElements(multiCell, root);
    expect(multiCellElements).toHaveLength(1);
    expect([...multiCellElements[0].querySelectorAll("table td")].map((cell) => cell.textContent)).toEqual([
      "cell A",
      "cell",
    ]);
  });

  it("filters user message fragments across a multi-message selection when user prompts are hidden", () => {
    const root = fixture();
    const user = root.querySelector("#msg-user-1")!;
    const assistant = root.querySelector("#msg-assistant-1")!;
    const userText = user.querySelector("strong:not(.role)")!.firstChild!;
    const assistantText = assistant.querySelector(".tok")!.firstChild!;
    const selection = selectText(userText, 0, assistantText, 5);

    const all = buildSelectionMessageElements(selection, root);
    expect(all.map((element) => element.getAttribute("data-role"))).toEqual(["user", "assistant"]);
    expect(all[0].textContent).toContain("alpha");
    expect(all[1].textContent).toContain("const");

    const assistantOnly = buildSelectionMessageElements(selection, root, { showUserMessages: false });
    expect(assistantOnly).toHaveLength(1);
    expect(assistantOnly[0].getAttribute("data-role")).toBe("assistant");
    expect(assistantOnly[0].textContent).toContain("const");
    expect(assistantOnly[0].textContent).not.toContain("alpha");

    const userOnly = selectText(userText, 0, userText, 5);
    expect(buildSelectionMessageElements(userOnly, root, { showUserMessages: false })).toEqual([]);
  });
});
