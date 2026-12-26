import {
  formatExportCwd,
  sanitizeExportPathSegments,
  sanitizeExportPathText,
  type PathDisplayMode,
} from "../utils/image-export-settings";

export interface ConversationImageMetadata {
  title: string;
  agent?: string | null;
  model?: string | null;
  cwd?: string | null;
  threadId?: string | null;
  timestamp?: string | null;
}

export interface ConversationImageOptions {
  width?: number;
  includeHeader?: boolean;
  metadata?: ConversationImageMetadata;
  pixelRatio?: number;
  maxHeight?: number;
  showModel?: boolean;
  hideTitle?: boolean;
  pathDisplay?: PathDisplayMode;
  cwd?: string | null;
}

export interface MessageCloneSanitizeOptions {
  pathDisplay?: PathDisplayMode;
  cwd?: string | null;
}

export interface SelectionMessageBuildOptions {
  showUserMessages?: boolean;
  pathDisplay?: PathDisplayMode;
  cwd?: string | null;
}

export interface RenderedConversationImage {
  blob: Blob;
  width: number;
  height: number;
  pixelRatio: number;
}

const DEFAULT_WIDTH = 880;
const MIN_WIDTH = 480;
const MAX_WIDTH = 1400;
const DEFAULT_MAX_HEIGHT = 15000;
const MAX_CANVAS_AREA = 16_000_000;
const CARD_PADDING = 20;

const PATH_TEXT_BOUNDARY_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "BR",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

const THEME_VARS = [
  "--bg",
  "--panel",
  "--panel-2",
  "--panel-3",
  "--border",
  "--border-strong",
  "--fg",
  "--fg-muted",
  "--fg-subtle",
  "--accent",
  "--accent-strong",
  "--accent-weak",
  "--ok",
  "--ok-weak",
  "--warn",
  "--warn-weak",
  "--danger",
  "--danger-weak",
  "--radius",
  "--mono",
] as const;

const THEME_FALLBACKS: Record<(typeof THEME_VARS)[number], string> = {
  "--bg": "#0d0f0e",
  "--panel": "#151816",
  "--panel-2": "#1b1f1c",
  "--panel-3": "#222723",
  "--border": "#2a302c",
  "--border-strong": "#3a433d",
  "--fg": "#f1f3ef",
  "--fg-muted": "#98a19a",
  "--fg-subtle": "#6f7871",
  "--accent": "#6e9ff8",
  "--accent-strong": "#8bb3ff",
  "--accent-weak": "rgba(110, 159, 248, 0.12)",
  "--ok": "#6fcf97",
  "--ok-weak": "rgba(111, 207, 151, 0.12)",
  "--warn": "#e7b75f",
  "--warn-weak": "rgba(231, 183, 95, 0.12)",
  "--danger": "#f07872",
  "--danger-weak": "rgba(240, 120, 114, 0.12)",
  "--radius": "7px",
  "--mono": 'ui-monospace, "JetBrains Mono", "Fira Code", SFMono-Regular, Menlo, monospace',
};

const INLINE_FONT_CACHE = new Map<string, string>();

export function clearInlineFontCache(): void {
  INLINE_FONT_CACHE.clear();
}

const EXPORT_BASE_CSS = `
[data-export-card] {
  box-sizing: border-box;
  margin: 0;
  padding: ${CARD_PADDING}px;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.55 Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
}
[data-export-card] *, [data-export-card] *::before, [data-export-card] *::after {
  box-sizing: border-box;
}
.export-frame {
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--bg);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.export-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.export-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.export-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  color: var(--fg);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.export-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--panel-2);
  color: var(--accent-strong);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: .04em;
}
.export-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  color: var(--fg-muted);
  font-size: 12px;
}
.export-meta .mono {
  font-family: var(--mono);
}
.export-messages {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[data-export-card] .message {
  margin: 0 !important;
  padding: 14px 16px !important;
  border: 1px solid var(--border) !important;
  border-radius: 8px !important;
  background: var(--panel) !important;
  box-shadow: none !important;
}
[data-export-card] .message--reasoning {
  background: transparent !important;
  border-style: dashed !important;
}
[data-export-card] .message > header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--fg-muted);
  font-size: 12px;
}
[data-export-card] .role {
  text-transform: capitalize;
  font-weight: 650;
}
[data-export-card] .role[data-role="assistant"] {
  color: var(--accent);
}
[data-export-card] .role[data-role="user"] {
  color: var(--ok);
}
[data-export-card] .message-body {
  margin-top: 10px;
  color: var(--fg);
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
[data-export-card] pre {
  margin: 10px 0 !important;
  padding: 12px 14px !important;
  border: 1px solid var(--border) !important;
  border-radius: 6px !important;
  background: var(--bg) !important;
  white-space: pre-wrap !important;
  word-break: break-word !important;
  overflow: visible !important;
  max-height: none !important;
  font: 12.5px/1.55 var(--mono) !important;
}
[data-export-card] pre code {
  white-space: pre-wrap !important;
  word-break: break-word !important;
}
[data-export-card] table {
  display: table !important;
  width: 100% !important;
  max-width: 100% !important;
  table-layout: auto;
  overflow: visible !important;
  border-collapse: collapse;
}
[data-export-card] th, [data-export-card] td {
  max-width: none !important;
  white-space: normal !important;
  overflow-wrap: anywhere;
}
[data-export-card] table code {
  white-space: pre-wrap !important;
}
[data-export-card] .export-mermaid {
  margin: 10px 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  text-align: center;
}
[data-export-card] .export-mermaid img {
  display: block;
  margin: 0 auto;
  max-width: 100%;
  height: auto;
}
.export-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  color: var(--fg-subtle);
  font-size: 11px;
}
`;

function isSameOriginUrl(rawUrl: string, baseUrl: string = window.location.href): URL | null {
  try {
    const resolved = new URL(rawUrl, baseUrl);
    return resolved.origin === window.location.origin ? resolved : null;
  } catch {
    return null;
  }
}

function isAllowedFontUrl(url: URL): boolean {
  return /\.(?:woff2|woff|ttf)$/i.test(url.pathname);
}

function isFontResponse(contentType: string): boolean {
  const mime = contentType.split(";", 1)[0].trim().toLowerCase();
  if (!mime) return true;
  if (mime.startsWith("text/") || mime === "application/json" || mime.endsWith("+xml")) return false;
  return mime.startsWith("font/")
    || mime === "application/octet-stream"
    || mime.startsWith("application/font-")
    || mime === "application/x-font-ttf"
    || mime === "application/x-font-woff"
    || mime === "application/vnd.ms-fontobject";
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not encode local font"));
    reader.readAsDataURL(blob);
  });
}

async function inlineLocalFontUrl(rawUrl: string, baseUrl: string): Promise<string | null> {
  const resolved = isSameOriginUrl(rawUrl, baseUrl);
  if (!resolved || !isAllowedFontUrl(resolved)) return null;
  const key = resolved.href;
  const cached = INLINE_FONT_CACHE.get(key);
  if (cached) return cached;
  try {
    const response = await fetch(key, { credentials: "same-origin" });
    if (!response.ok) return null;
    // Reject SPA HTML fallbacks so missed font URLs never poison the cache.
    if (!isFontResponse(response.headers?.get?.("Content-Type") ?? "")) return null;
    const dataUrl = await blobToDataUrl(await response.blob());
    if (!dataUrl.startsWith("data:") || dataUrl.startsWith("data:text/html")) return null;
    INLINE_FONT_CACHE.set(key, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

function hasNonDataUrl(cssText: string): boolean {
  for (const match of cssText.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
    if (!match[1].trim().toLowerCase().startsWith("data:")) {
      return true;
    }
  }
  return false;
}

function findTopLevelDeclaration(cssText: string, property: string): { start: number; valueStart: number; valueEnd: number; end: number } | null {
  const propLower = property.toLowerCase();
  const blockStart = cssText.indexOf("{");
  if (blockStart < 0) return null;

  let quote: string | null = null;
  let parenDepth = 0;
  let declStart = blockStart + 1;
  let colonIdx = -1;

  for (let i = blockStart + 1; i < cssText.length; i += 1) {
    const ch = cssText[i];
    if (quote) {
      if (ch === "\\" && i + 1 < cssText.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (parenDepth === 0) {
      if (ch === ":" && colonIdx < 0) {
        colonIdx = i;
      } else if (ch === ";" || ch === "}") {
        if (colonIdx > declStart) {
          const name = cssText.slice(declStart, colonIdx).trim().toLowerCase();
          if (name === propLower) {
            return {
              start: declStart,
              valueStart: colonIdx + 1,
              valueEnd: i,
              end: ch === ";" ? i + 1 : i,
            };
          }
        }
        if (ch === "}") break;
        declStart = i + 1;
        colonIdx = -1;
      }
    }
  }
  return null;
}

function splitTopLevelCommas(value: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let parenDepth = 0;
  let start = 0;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === "\\" && i + 1 < value.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (parenDepth === 0 && ch === ",") {
      const part = value.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

async function rewriteFontFaceRule(cssText: string, baseUrl: string): Promise<string | null> {
  const decl = findTopLevelDeclaration(cssText, "src");
  if (!decl) return null;
  const sources = splitTopLevelCommas(cssText.slice(decl.valueStart, decl.valueEnd));
  const woff2Sources = sources.filter((part) =>
    /(?:\.woff2(?:[?#]|["'\s)]|$)|data:font\/woff2|format\(\s*["']?woff2["']?\s*\))/i.test(part)
  );
  const selectedSources = woff2Sources.length > 0 ? woff2Sources : sources;

  const rewrittenParts: string[] = [];
  for (const part of selectedSources) {
    const urlMatch = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(part);
    if (!urlMatch) {
      rewrittenParts.push(part);
      continue;
    }
    const rawUrl = urlMatch[1].trim();
    if (rawUrl.toLowerCase().startsWith("data:")) {
      rewrittenParts.push(part);
      continue;
    }
    const inlined = await inlineLocalFontUrl(rawUrl, baseUrl);
    if (inlined) {
      rewrittenParts.push(part.replace(urlMatch[0], `url("${inlined}")`));
    }
  }
  if (rewrittenParts.length === 0) return null;
  const rewritten = `${cssText.slice(0, decl.start)} src: ${rewrittenParts.join(", ")};${cssText.slice(decl.end)}`;
  return hasNonDataUrl(rewritten) ? null : rewritten;
}

// Only inline same-origin styles (and local KaTeX woff2 fonts when math is present) so
// exported images never trigger outbound network requests or taint the canvas.
async function collectSameOriginCss(includeMathFonts: boolean): Promise<string> {
  const chunks: string[] = [];
  const pendingFonts: { index: number; promise: Promise<string | null> }[] = [];

  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.href && !isSameOriginUrl(sheet.href)) continue;
    const baseUrl = sheet.href || window.location.href;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      const cssText = rule.cssText;
      if (/^@import\b/i.test(cssText)) continue;
      if (/^@font-face\b/i.test(cssText)) {
        if (!includeMathFonts) continue;
        const index = chunks.length;
        chunks.push("");
        pendingFonts.push({ index, promise: rewriteFontFaceRule(cssText, baseUrl) });
        continue;
      }
      if (hasNonDataUrl(cssText)) continue;
      chunks.push(cssText);
    }
  }

  if (pendingFonts.length > 0) {
    const resolvedFonts = await Promise.all(pendingFonts.map((item) => item.promise));
    for (let i = 0; i < pendingFonts.length; i += 1) {
      const css = resolvedFonts[i];
      if (css) chunks[pendingFonts[i].index] = css;
    }
  }

  return chunks.filter(Boolean).join("\n");
}

function unwrapElement(element: Element) {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) {
    parent.insertBefore(element.firstChild, element);
  }
  element.remove();
}

function sanitizeCloneTextPaths(clone: HTMLElement, cwd: string | null, pathDisplay: PathDisplayMode): void {
  const runs: Text[][] = [];
  let currentRun: Text[] = [];

  const flushRun = () => {
    if (currentRun.length) {
      runs.push(currentRun);
      currentRun = [];
    }
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      if (textNode.nodeValue) currentRun.push(textNode);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (PATH_TEXT_BOUNDARY_TAGS.has(element.tagName.toUpperCase())) {
      flushRun();
      for (const child of Array.from(element.childNodes)) visit(child);
      flushRun();
      return;
    }
    for (const child of Array.from(element.childNodes)) visit(child);
  };

  for (const child of Array.from(clone.childNodes)) visit(child);
  flushRun();

  for (const run of runs) {
    const values = run.map((node) => node.nodeValue ?? "");
    const sanitized = sanitizeExportPathSegments(values, cwd, pathDisplay);
    for (let index = 0; index < run.length; index += 1) {
      if (sanitized[index] !== values[index]) run[index].nodeValue = sanitized[index];
    }
  }
}

export function sanitizeMessageClone(
  source: HTMLElement,
  options?: MessageCloneSanitizeOptions,
): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.classList.remove("flash", "message--selected");

  for (const unwanted of Array.from(
    clone.querySelectorAll(
      [
        "button",
        "input",
        "script",
        "iframe",
        "object",
        "embed",
        "video",
        "audio",
        ".copy",
        ".copy-image-btn",
        ".message-select",
        ".select-qa-btn",
        ".code-block-bar",
        ".mermaid-toolbar",
        ".mermaid-copy-error",
        ".mermaid-error",
        ".mermaid-source[hidden]",
      ].join(", ")
    )
  )) {
    unwanted.remove();
  }

  for (const mark of Array.from(clone.querySelectorAll("mark"))) {
    unwrapElement(mark);
  }

  for (const mermaidBlock of Array.from(clone.querySelectorAll<HTMLElement>("[data-mermaid]"))) {
    const img = mermaidBlock.querySelector<HTMLImageElement>(".mermaid-canvas img");
    if (img && img.src.startsWith("data:image/svg+xml")) {
      const staticImg = document.createElement("img");
      staticImg.src = img.src;
      staticImg.alt = img.alt || "Mermaid diagram";
      if (img.width > 0) staticImg.setAttribute("width", String(img.width));
      if (img.height > 0) staticImg.setAttribute("height", String(img.height));
      const wrapper = document.createElement("div");
      wrapper.className = "export-mermaid";
      wrapper.append(staticImg);
      mermaidBlock.replaceWith(wrapper);
    }
  }

  // Strip non-data images so external URLs cannot taint the output canvas.
  for (const img of Array.from(clone.querySelectorAll<HTMLImageElement>("img"))) {
    const src = img.getAttribute("src") ?? "";
    if (!src.startsWith("data:")) {
      img.remove();
    }
  }

  const pathDisplay = options?.pathDisplay;
  if (pathDisplay === "relative" || pathDisplay === "hidden") {
    sanitizeCloneTextPaths(clone, options?.cwd ?? null, pathDisplay);
  }

  return clone;
}

export function buildExportCard(
  messageElements: HTMLElement[],
  options: ConversationImageOptions,
): HTMLElement {
  const rootStyle = getComputedStyle(document.documentElement);
  const card = document.createElement("div");
  card.setAttribute("data-export-card", "true");
  for (const variable of THEME_VARS) {
    const value = rootStyle.getPropertyValue(variable).trim() || THEME_FALLBACKS[variable];
    card.style.setProperty(variable, value);
  }

  const frame = document.createElement("div");
  frame.className = "export-frame";

  const meta = options.metadata;
  const pathDisplay = options.pathDisplay ?? "relative";
  const cwd = options.cwd ?? meta?.cwd ?? null;
  if (options.includeHeader !== false && meta) {
    const header = document.createElement("div");
    header.className = "export-header";

    const titleRow = document.createElement("div");
    titleRow.className = "export-title-row";
    const heading = document.createElement("h2");
    heading.className = "export-title";
    const title = meta.title || "Session conversation";
    heading.textContent = options.hideTitle
      ? "Assistant response"
      : sanitizeExportPathText(title, cwd, pathDisplay);
    titleRow.append(heading);
    if (meta.agent) {
      const badge = document.createElement("span");
      badge.className = "export-pill";
      badge.textContent = meta.agent;
      titleRow.append(badge);
    }
    header.append(titleRow);

    const metaRow = document.createElement("div");
    metaRow.className = "export-meta";
    const metaItems: { text: string; mono?: boolean }[] = [];
    if (meta.model && options.showModel !== false) metaItems.push({ text: meta.model });
    if (meta.timestamp) metaItems.push({ text: meta.timestamp });
    if (meta.cwd) {
      const cwdLabel = formatExportCwd(meta.cwd, pathDisplay);
      if (cwdLabel) metaItems.push({ text: cwdLabel, mono: true });
    }
    if (meta.threadId) metaItems.push({ text: meta.threadId.slice(0, 18), mono: true });
    for (const item of metaItems) {
      const span = document.createElement("span");
      if (item.mono) span.className = "mono";
      span.textContent = item.text;
      metaRow.append(span);
    }
    if (metaRow.childElementCount > 0) header.append(metaRow);
    frame.append(header);
  }

  const body = document.createElement("div");
  body.className = "export-messages";
  for (const el of messageElements) {
    body.append(sanitizeMessageClone(el, { pathDisplay, cwd }));
  }
  frame.append(body);

  const footer = document.createElement("div");
  footer.className = "export-footer";
  const countLabel = document.createElement("span");
  countLabel.textContent = `${messageElements.length} message${messageElements.length === 1 ? "" : "s"}`;
  const brand = document.createElement("span");
  brand.textContent = "Agent Observatory";
  footer.append(countLabel, brand);
  frame.append(footer);

  card.append(frame);
  return card;
}

function resolveSelectionRange(selection: Selection | Range): Range | null {
  if (typeof Range !== "undefined" && selection instanceof Range) return selection;
  const domSelection = selection as Selection;
  if (!domSelection || domSelection.rangeCount === 0) return null;
  return domSelection.getRangeAt(0);
}

function rangeIntersectsNode(range: Range, node: Node): boolean {
  if (range.collapsed) return false;
  if (typeof range.intersectsNode === "function") return range.intersectsNode(node);
  const probe = range.cloneRange();
  probe.selectNode(node);
  return (
    range.compareBoundaryPoints(Range.START_TO_END, probe) > 0 &&
    range.compareBoundaryPoints(Range.END_TO_START, probe) < 0
  );
}

function rangeContainsNode(range: Range, node: Node): boolean {
  const probe = range.cloneRange();
  probe.selectNode(node);
  return (
    range.compareBoundaryPoints(Range.START_TO_START, probe) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, probe) >= 0
  );
}

function wrapSelectionFragment(fragment: DocumentFragment, commonAncestor: Node, body: HTMLElement): Node {
  const chain: Element[] = [];
  let current: Element | null =
    commonAncestor.nodeType === Node.ELEMENT_NODE
      ? (commonAncestor as Element)
      : commonAncestor.parentElement;
  while (current && current !== body && body.contains(current)) {
    chain.push(current);
    current = current.parentElement;
  }
  let wrapped: Node = fragment;
  for (const ancestor of chain) {
    const clone = ancestor.cloneNode(false) as Element;
    clone.appendChild(wrapped);
    wrapped = clone;
  }
  return wrapped;
}

function messageRole(message: HTMLElement): string {
  const explicit = message.getAttribute("data-role");
  if (explicit) return explicit;
  const roleEl = message.querySelector(".role");
  const text = roleEl?.textContent?.trim();
  return text || "assistant";
}

function messageBody(message: HTMLElement): HTMLElement | null {
  return message.querySelector<HTMLElement>(".message-body") ?? message.querySelector<HTMLElement>("pre");
}

export function selectionIntersectsMessageBody(
  selection: Selection | Range,
  rootContainer: ParentNode,
): boolean {
  const range = resolveSelectionRange(selection);
  if (!range || range.collapsed) return false;
  for (const message of Array.from(rootContainer.querySelectorAll<HTMLElement>(".message"))) {
    if (!rangeIntersectsNode(range, message)) continue;
    const body = messageBody(message);
    if (body && rangeIntersectsNode(range, body)) return true;
  }
  return false;
}

function buildPartialMessageElement(message: HTMLElement, body: HTMLElement, range: Range): HTMLElement | null {
  const localRange = range.cloneRange();
  if (!body.contains(localRange.startContainer)) localRange.setStart(body, 0);
  if (!body.contains(localRange.endContainer)) localRange.setEnd(body, body.childNodes.length);
  if (localRange.collapsed) return null;

  const fragment = localRange.cloneContents();
  if (!fragment.textContent?.trim() && fragment.childElementCount === 0) return null;
  const wrapped = wrapSelectionFragment(fragment, localRange.commonAncestorContainer, body);

  const role = messageRole(message);
  const synthetic = document.createElement(message.tagName.toLowerCase() === "article" ? "article" : "div");
  synthetic.className = "message";
  synthetic.setAttribute("data-role", role);

  const header = document.createElement("header");
  const roleEl = document.createElement("strong");
  roleEl.className = "role";
  roleEl.setAttribute("data-role", role);
  roleEl.textContent = role;
  header.append(roleEl);
  synthetic.append(header);

  if (body.matches(".message-body")) {
    const bodyClone = document.createElement("div");
    bodyClone.className = "message-body";
    bodyClone.append(wrapped);
    synthetic.append(bodyClone);
  } else {
    const pre = document.createElement("pre");
    pre.append(wrapped);
    synthetic.append(pre);
  }
  return synthetic;
}

export function buildSelectionMessageElements(
  selection: Selection | Range,
  rootContainer: ParentNode,
  options: SelectionMessageBuildOptions = {},
): HTMLElement[] {
  const range = resolveSelectionRange(selection);
  if (!range || range.collapsed) return [];
  const showUserMessages = options.showUserMessages !== false;
  const elements: HTMLElement[] = [];

  for (const message of Array.from(rootContainer.querySelectorAll<HTMLElement>(".message"))) {
    if (!rangeIntersectsNode(range, message)) continue;
    const body = messageBody(message);
    if (!body || !rangeIntersectsNode(range, body)) continue;
    const role = messageRole(message);
    if (!showUserMessages && role === "user") continue;

    if (rangeContainsNode(range, message)) {
      elements.push(message.cloneNode(true) as HTMLElement);
      continue;
    }
    const partial = buildPartialMessageElement(message, body, range);
    if (partial) elements.push(partial);
  }
  return elements;
}

function loadSvgImage(svgMarkup: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "sync";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not rasterize the conversation image"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  });
}

export async function renderConversationImage(
  messageElements: HTMLElement[],
  options: ConversationImageOptions = {},
): Promise<RenderedConversationImage> {
  if (!messageElements.length) {
    throw new Error("Select at least one message to capture");
  }

  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(options.width ?? DEFAULT_WIDTH)));
  const maxHeight = options.maxHeight ?? DEFAULT_MAX_HEIGHT;
  const card = buildExportCard(messageElements, options);
  const includeMathFonts = card.querySelector(".katex") !== null;
  const pageCss = await collectSameOriginCss(includeMathFonts);

  const host = document.createElement("div");
  host.style.position = "fixed";
  host.style.left = "-100000px";
  host.style.top = "0";
  host.style.width = `${width}px`;
  host.style.pointerEvents = "none";
  host.style.zIndex = "-1";
  const measureStyle = document.createElement("style");
  measureStyle.textContent = EXPORT_BASE_CSS;
  host.append(measureStyle, card);
  document.body.append(host);

  let exportWidth = width;
  let exportHeight = 0;
  try {
    const rect = card.getBoundingClientRect();
    exportWidth = Math.max(width, Math.ceil(rect.width));
    exportHeight = Math.max(120, Math.ceil(rect.height || card.scrollHeight));
  } finally {
    host.remove();
  }

  if (exportHeight > maxHeight || exportWidth * exportHeight > MAX_CANVAS_AREA) {
    throw new Error(
      `Selected conversation is too large (${exportWidth}×${exportHeight}px). Select fewer messages or split into multiple images.`
    );
  }

  const desiredRatio = options.pixelRatio ?? Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const maxHeightRatio = maxHeight / exportHeight;
  const maxAreaRatio = Math.sqrt(MAX_CANVAS_AREA / (exportWidth * exportHeight));
  const clampedRatio = Math.min(desiredRatio, maxHeightRatio, maxAreaRatio);
  const pixelRatio = clampedRatio < desiredRatio
    ? Math.max(1, Math.floor(clampedRatio * 10) / 10)
    : desiredRatio;

  const wrapper = document.createElement("div");
  wrapper.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  wrapper.style.width = `${exportWidth}px`;
  const styleEl = document.createElement("style");
  styleEl.textContent = `${pageCss}\n${EXPORT_BASE_CSS}`;
  wrapper.append(styleEl, card);
  const serialized = new XMLSerializer().serializeToString(wrapper);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${exportWidth}" height="${exportHeight}" viewBox="0 0 ${exportWidth} ${exportHeight}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
  const renderedImg = await loadSvgImage(svg);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(exportWidth * pixelRatio);
  canvas.height = Math.round(exportHeight * pixelRatio);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not create the conversation image canvas");
  }
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.fillStyle = card.style.getPropertyValue("--bg") || THEME_FALLBACKS["--bg"];
  context.fillRect(0, 0, exportWidth, exportHeight);
  context.drawImage(renderedImg, 0, 0, exportWidth, exportHeight);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (encoded) => (encoded ? resolve(encoded) : reject(new Error("Could not encode the conversation image"))),
      "image/png",
    );
  });

  return { blob, width: exportWidth, height: exportHeight, pixelRatio };
}

export async function copyPngBlob(
  blob: Blob,
  clipboard: Pick<Clipboard, "write"> | undefined = navigator.clipboard,
): Promise<void> {
  if (!clipboard || typeof clipboard.write !== "function" || typeof ClipboardItem === "undefined") {
    throw new Error("Image clipboard is unavailable in this browser");
  }
  await clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function downloadPngBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  // Capture revokeObjectURL now: the global URL may be swapped before the delayed cleanup runs.
  const revoke = typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.endsWith(".png") ? filename : `${filename}.png`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (revoke) window.setTimeout(() => revoke(url), 1000);
}
