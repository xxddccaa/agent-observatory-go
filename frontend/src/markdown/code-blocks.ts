export type CodeCopyFn = (text: string) => Promise<boolean>;

function detectCodeLanguage(pre: HTMLPreElement): string {
  const fromPre = pre.getAttribute("data-language")?.trim();
  if (fromPre) return fromPre;
  const code = pre.querySelector("code");
  const classMatch = code?.className.match(/\blanguage-([a-z0-9_+-]+)\b/i);
  return classMatch ? classMatch[1].toLowerCase() : "";
}

function createCodeBlockBar(pre: HTMLPreElement, copyText: CodeCopyFn): HTMLDivElement {
  const bar = document.createElement("div");
  bar.className = "code-block-bar";

  const lang = document.createElement("span");
  lang.className = "code-block-lang";
  lang.textContent = detectCodeLanguage(pre) || "code";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-copy-btn";
  button.textContent = "Copy";
  button.setAttribute("aria-label", "Copy code");

  let resetTimer: number | undefined;
  button.addEventListener("click", () => {
    void (async () => {
      const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
      let ok = false;
      try {
        ok = await copyText(text);
      } catch {
        ok = false;
      }
      button.textContent = ok ? "Copied" : "Copy failed";
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        button.textContent = "Copy";
      }, 1600);
    })();
  });

  bar.append(lang, button);
  return bar;
}

export function enhanceCodeBlocks(
  root: HTMLElement,
  bars: WeakMap<HTMLPreElement, HTMLDivElement>,
  copyText: CodeCopyFn,
): void {
  // Bind each <pre> to its own bar so Vue keyed VNode patches never orphan or steal a sibling's bar.
  const activeBars = new Set<HTMLElement>();
  const blocks = root.querySelectorAll<HTMLPreElement>(".message-body pre");
  for (const pre of Array.from(blocks)) {
    if (pre.closest("[data-mermaid]")) continue;
    let bar = bars.get(pre);
    if (!bar) {
      bar = createCodeBlockBar(pre, copyText);
      bars.set(pre, bar);
    }
    activeBars.add(bar);
    if (pre.previousElementSibling !== bar) {
      // Inserting before <pre> keeps the existing <pre> node intact for DOM identity checks.
      pre.before(bar);
    }
  }

  for (const existingBar of Array.from(root.querySelectorAll<HTMLElement>(".message-body .code-block-bar"))) {
    if (!activeBars.has(existingBar)) {
      existingBar.remove();
    }
  }
}
