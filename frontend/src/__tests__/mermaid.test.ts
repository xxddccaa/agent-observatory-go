import { afterEach, describe, expect, it, vi } from "vitest";
import { installMermaidFrame } from "../markdown/mermaid-frame";
import type { MermaidFrame } from "../markdown/mermaid-frame-client";
import { createMermaidRenderer, sanitizeMermaidSvg } from "../markdown/mermaid";
import { copyMermaidSnapshot } from "../markdown/mermaid-image";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 260"><title>Flow</title><text>Example</text></svg>';
const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
  mermaidAPI: { getDiagramFromText: vi.fn(), defaultConfig: { securityLevel: "strict", maxEdges: 600 } },
}));
vi.mock("mermaid", () => ({ default: mermaid }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockRasterizer() {
  const context = { setTransform: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
  const png = new Blob(["png"], { type: "image/png" });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(png));
  vi.stubGlobal("ClipboardItem", class {
    constructor(readonly types: Record<string, Blob>) {}
  });
  return { context, png };
}

function diagramCanvas() {
  const canvas = document.createElement("div");
  const image = document.createElement("img");
  Object.defineProperties(canvas, { clientWidth: { value: 640 }, clientHeight: { value: 360 } });
  Object.defineProperties(image, {
    width: { value: 1200 }, height: { value: 600 }, complete: { value: true }, naturalWidth: { value: 1200 },
  });
  return { canvas, image };
}

describe("Mermaid renderer", () => {
  it("copies the current zoomed and panned viewport as a PNG", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const { context, png } = mockRasterizer();
    const { canvas, image } = diagramCanvas();
    const write = vi.fn().mockResolvedValue(undefined);

    await copyMermaidSnapshot(canvas, image, { scale: 0.5, x: -100, y: 50 }, { write });

    const output = vi.mocked(HTMLCanvasElement.prototype.toBlob).mock.instances[0]!;
    expect(output.width).toBe(1280);
    expect(output.height).toBe(720);
    expect(context.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(context.drawImage).toHaveBeenCalledWith(image, -80, 80, 600, 300);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0][0].types["image/png"]).toBe(png);
  });

  it("propagates clipboard failures and rejects unavailable image clipboard support", async () => {
    mockRasterizer();
    const { canvas, image } = diagramCanvas();
    const view = { scale: 1, x: 0, y: 0 };
    const denied = new Error("clipboard permission denied");
    await expect(copyMermaidSnapshot(canvas, image, view, { write: vi.fn().mockRejectedValue(denied) })).rejects.toBe(denied);
    vi.stubGlobal("ClipboardItem", undefined);
    await expect(copyMermaidSnapshot(canvas, image, view, { write: vi.fn() })).rejects.toThrow("Image clipboard is unavailable");
  });

  it("shares work in progress and avoids evicting a batch's cache hits to make room for queued misses", async () => {
    const draw = vi.fn().mockResolvedValue(SVG);
    const render = createMermaidRenderer(draw, 24);
    const sources = Array.from({ length: 25 }, (_, index) => `source ${index}`);
    const first = render(sources[0]);
    expect(render(sources[0])).toBe(first);
    await Promise.all(sources.map((source) => render(source)));
    expect(await first).toMatchObject({ width: 1024, height: 260, title: "Flow" });
    expect(draw).toHaveBeenCalledTimes(25);
    await Promise.all(sources.map((source) => render(source)));
    expect(draw).toHaveBeenCalledTimes(26);
  });

  it("skips queued diagrams whose consumers left and retries after a failure", async () => {
    const pending = deferred<string>();
    const draw = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(SVG);
    const render = createMermaidRenderer(draw);
    const first = render("first");
    let active = true;
    const removed = expect(render("removed", () => active)).rejects.toThrow("no longer visible");
    const failure = expect(render("failure")).rejects.toThrow("offline");
    await Promise.resolve();
    active = false;
    pending.resolve(SVG);
    await Promise.all([first, removed, failure]);
    await expect(render("failure")).resolves.toMatchObject({ title: "Flow" });
    expect(draw.mock.calls.map(([source]) => source)).toEqual(["first", "failure", "failure"]);
  });

  it("falls back when HTML labels would be lost on sanitization", async () => {
    const svg = SVG.replace("<text>Example</text>", "<foreignObject><span>Formula</span></foreignObject>");
    await expect(createMermaidRenderer(async () => svg)("sequence math")).rejects.toThrow("unsupported HTML labels");
  });

  it("checks extracted state edges before drawing and keeps the strict config", async () => {
    mermaid.render.mockResolvedValue({ svg: SVG });
    const frame = { document } as MermaidFrame;
    installMermaidFrame(frame);
    const extract = vi.fn();
    const statements = [{}];
    const state = (length: number) => ({ type: "stateDiagram", db: {
      extract, getRootDocV2: () => statements, getData: () => ({ edges: Array.from({ length }) }),
    } });
    mermaid.mermaidAPI.getDiagramFromText.mockRejectedValueOnce(new Error("bad syntax"))
      .mockResolvedValueOnce(state(601)).mockResolvedValueOnce(state(600));
    await expect(frame.drawMermaidSvg!("bad syntax")).rejects.toThrow("bad syntax");
    await expect(frame.drawMermaidSvg!("too many edges")).rejects.toThrow("render budget");
    expect(extract).toHaveBeenCalledWith(statements);
    expect(mermaid.render).not.toHaveBeenCalled();
    await expect(frame.drawMermaidSvg!("allowed state chart")).resolves.toBe(SVG);
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({
      startOnLoad: false, securityLevel: "strict", htmlLabels: false, maxEdges: 600,
      secure: expect.arrayContaining(["securityLevel", "maxEdges", "dompurifyConfig"]),
    }));
  });

  it("strips external SVG references and scripting while retaining local marker styles", () => {
    const diagram = sanitizeMermaidSvg(`<svg viewBox="0 0 400 300" xmlns="http://www.w3.org/2000/svg">
      <script>alert(1)</script><foreignObject><p>HTML</p></foreignObject>
      <style>@import 'https://remote.invalid/styles';</style>
      <image href="https://remote.invalid/image.png"/><a href="https://remote.invalid/">Link</a>
      <defs><marker id="arrow"/></defs><path d="M0 1H20" onload="alert(2)" marker-end="url(#arrow)" filter="url(https://remote.invalid/filter)"/>
      <rect style="fill:url(https://remote.invalid/fill)"/><style>path{stroke:blue;marker-end:url(#arrow)}</style>
    </svg>`);
    const svg = decodeURIComponent(diagram.imageUrl.split(",")[1]);
    expect(svg).not.toMatch(/script|foreignObject|https?:\/\/remote|onload|<image/i);
    expect(svg).toContain('marker-end="url(#arrow)"');
    expect(svg).toContain("stroke:blue");
    expect(svg).toContain('width="400"');
    expect(svg).toContain('height="300"');
  });
});
