import DOMPurify from "dompurify";
import { drawMermaidSvg } from "./mermaid-frame-client";
import { attachMermaidViewport } from "./mermaid-viewport";

const LOCAL_FRAGMENT = /^#[\w:.-]+$/;
const RESOURCE_SYNTAX = /@import\b|\b(?:url|(?:-webkit-)?image-set|src)\s*\(/i;

interface Diagram {
  imageUrl: string;
  width: number;
  height: number;
  title: string;
}

function localStyles(value: string): boolean {
  if (value.includes("\\")) return false;
  const remaining = value.replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\burl\(\s*(?:#[\w:.-]+|"#[\w:.-]+"|'#[\w:.-]+')\s*\)/gi, "");
  return !RESOURCE_SYNTAX.test(remaining);
}

export function sanitizeMermaidSvg(markup: string): Diagram {
  const clean = DOMPurify.sanitize(markup, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject", "image", "feImage", "animate", "animateMotion", "animateTransform", "set"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  const svg = clean?.querySelector("svg");
  const bounds = svg?.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (!svg || bounds?.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0) {
    throw new Error("Missing diagram dimensions");
  }

  for (const element of [svg, ...svg.querySelectorAll("*")]) {
    if (element.localName === "style" && !localStyles(element.textContent ?? "")) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.localName.toLowerCase();
      if (name.startsWith("on") || name === "src" || name === "base" ||
          (name === "href" && !LOCAL_FRAGMENT.test(attribute.value)) ||
          ((name === "style" || RESOURCE_SYNTAX.test(attribute.value) || attribute.value.includes("\\")) && !localStyles(attribute.value))) {
        element.removeAttributeNode(attribute);
      }
    }
  }

  const width = Math.ceil(bounds[2]);
  const height = Math.ceil(bounds[3]);
  const title = svg.querySelector("title")?.textContent?.trim() || "Mermaid diagram";
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.removeAttribute("style");
  const svgText = new XMLSerializer().serializeToString(svg);
  return { imageUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`, width, height, title };
}

export function createMermaidRenderer(draw = drawMermaidSvg, cacheLimit = 24) {
  const cache = new Map<string, Diagram>();
  const pending = new Map<string, { promise: Promise<Diagram>; isCurrent: (() => boolean)[] }>();
  let queue: Promise<unknown> = Promise.resolve();

  return (source: string, isCurrent: () => boolean = () => true): Promise<Diagram> => {
    const cached = cache.get(source);
    if (cached) {
      cache.delete(source);
      cache.set(source, cached);
      return Promise.resolve(cached);
    }
    const existing = pending.get(source);
    if (existing) {
      existing.isCurrent.push(isCurrent);
      return existing.promise;
    }

    const consumers = [isCurrent];
    const promise = queue.then(async () => {
      if (!consumers.some((current) => current())) throw new Error("Diagram is no longer visible");
      const svg = await draw(source);
      // Stripping foreignObject can remove the only copy of labels such as sequence math.
      if (/<foreignObject[\s>]/i.test(svg)) throw new Error("Diagram contains unsupported HTML labels");
      const diagram = sanitizeMermaidSvg(svg);
      cache.set(source, diagram);
      if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
      return diagram;
    }).finally(() => pending.delete(source));
    pending.set(source, { promise, isCurrent: consumers });
    queue = promise.catch(() => undefined);
    return promise;
  };
}

const renderDiagram = createMermaidRenderer();

function toolbarButton(label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  return button;
}

export async function enhanceMermaidBlock(
  block: HTMLElement,
  isCurrent: () => boolean,
  updateLayout: (update: () => void, follow: boolean) => void,
) {
  const source = block.querySelector<HTMLPreElement>(".mermaid-source");
  if (!source) return;

  let diagram: Diagram;
  try {
    diagram = await renderDiagram(source.textContent ?? "", isCurrent);
  } catch {
    if (!isCurrent()) return;
    const error = document.createElement("p");
    error.className = "mermaid-error";
    error.setAttribute("role", "status");
    error.textContent = "Could not render Mermaid diagram. Showing source.";
    updateLayout(() => block.prepend(error), true);
    return;
  }
  if (!isCurrent()) return;

  const canvas = document.createElement("div");
  canvas.className = "mermaid-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "region");
  canvas.setAttribute("aria-label", diagram.title);
  canvas.setAttribute("aria-description", "Use the arrow keys to pan, plus and minus to zoom, zero to fit, or one for actual size.");
  canvas.title = "Drag to pan. Ctrl or Command + scroll to zoom.";
  canvas.style.aspectRatio = `${diagram.width} / ${diagram.height}`;
  const image = document.createElement("img");
  image.alt = diagram.title;
  image.width = diagram.width;
  image.height = diagram.height;
  image.src = diagram.imageUrl;
  image.draggable = false;
  canvas.style.setProperty("--mermaid-image-width", `${diagram.width}px`);
  canvas.style.setProperty("--mermaid-image-height", `${diagram.height}px`);
  canvas.append(image);

  const toolbar = document.createElement("div");
  toolbar.className = "mermaid-toolbar";
  const zoomControls = document.createElement("div");
  zoomControls.className = "mermaid-tools";
  zoomControls.setAttribute("role", "group");
  zoomControls.setAttribute("aria-label", "Diagram zoom");
  const viewport = attachMermaidViewport(canvas, image, zoomControls);
  const refreshViewport = viewport.paint;
  const displayControls = document.createElement("div");
  displayControls.className = "mermaid-tools";
  const copy = toolbarButton("Copy image");
  copy.title = "Copy the current diagram view as an image";
  copy.setAttribute("aria-label", copy.title);
  const setCopyLabel = (label: string) => {
    copy.textContent = label;
    copy.setAttribute("aria-label", label === "Copy image" ? copy.title : label);
  };
  const copyError = document.createElement("p");
  copyError.className = "mermaid-copy-error";
  copyError.setAttribute("role", "status");
  copyError.hidden = true;
  copyError.textContent = "Could not copy the image. Check clipboard permissions and try again.";
  let copyResetTimer: number | undefined;
  copy.addEventListener("click", () => {
    void (async () => {
      copy.disabled = true;
      setCopyLabel("Copying…");
      copyError.hidden = true;
      try {
        await viewport.copy();
        setCopyLabel("Copied");
        window.clearTimeout(copyResetTimer);
        copyResetTimer = window.setTimeout(() => {
          setCopyLabel("Copy image");
          copy.disabled = false;
        }, 1800);
      } catch {
        setCopyLabel("Copy failed");
        if (!canvas.hidden) copyError.hidden = false;
        copy.disabled = false;
      }
    })();
  });
  const toggle = toolbarButton("Source");
  toggle.addEventListener("click", () => updateLayout(() => {
    const showSource = source.hidden;
    source.hidden = !showSource;
    canvas.hidden = showSource;
    copy.hidden = showSource;
    zoomControls.hidden = showSource;
    if (showSource) copyError.hidden = true;
    else refreshViewport();
    toggle.textContent = showSource ? "Diagram" : "Source";
  }, false));
  displayControls.append(copy, toggle);
  toolbar.append(zoomControls, displayControls);
  if (document.fullscreenEnabled && typeof block.requestFullscreen === "function") {
    const fullscreen = toolbarButton("Fullscreen");
    fullscreen.addEventListener("click", () => {
      const transition = document.fullscreenElement === block ? document.exitFullscreen() : block.requestFullscreen();
      void transition.catch(() => undefined);
    });
    block.addEventListener("fullscreenchange", () => {
      const expanded = document.fullscreenElement === block;
      fullscreen.textContent = expanded ? "Exit fullscreen" : "Fullscreen";
      canvas.title = expanded ? "Drag to pan. Scroll or pinch to zoom." : "Drag to pan. Ctrl or Command + scroll to zoom.";
      if (!canvas.hidden) refreshViewport();
    });
    displayControls.append(fullscreen);
  }

  updateLayout(() => {
    source.hidden = true;
    block.prepend(toolbar, canvas);
    block.append(copyError);
  }, true);
}
