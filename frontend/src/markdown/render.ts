import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";
import "katex/dist/katex.min.css";

interface RenderEnvironment {
  highlightTerm?: string;
}

export type MarkdownHighlighter = (source: string, language: string) => string;
export type MarkdownRenderer = (source: string, highlightTerm?: string) => string;
type MarkdownItInstance = InstanceType<typeof MarkdownIt>;
const SAFE_BREAK_PATTERN = /^<br(?:\s*\/)?>/i;

function fenceLanguage(info: string): string {
  return info.trim().split(/\s+/, 1)[0].toLowerCase();
}

function isMermaidLanguage(language: string): boolean {
  return language === "mermaid" || language === "mmd";
}

function wrappedMarkdown(markdown: MarkdownItInstance, content: string) {
  if (!/^\s*(?:`{3,}|~{3,})/.test(content) && !content.trimStart().split("\n", 1)[0].includes("|")) return;
  const tokens = markdown.parse(content, {});
  const first = tokens[0];
  if (!first?.map) return;

  // Reference definitions produce no tokens, so also check the raw lines around the block.
  const [start, end] = first.map;
  const lines = content.split("\n");
  if (lines.slice(0, start).some((line) => line.trim()) || lines.slice(end).some((line) => line.trim())) return;
  if (first.type === "table_open" && tokens[tokens.length - 1]?.type === "table_close") return { table: tokens };
  if (tokens.length !== 1 || first.type !== "fence" || !isMermaidLanguage(fenceLanguage(first.info))) return;
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[end - 1]);
  if (closing?.[1].startsWith(first.markup)) return { source: first.content };
}

function renderHighlightedText(markdown: MarkdownItInstance, value: string, term: string): string {
  const needle = term.trim();
  if (!needle) return markdown.utils.escapeHtml(value);

  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  let output = "";
  let cursor = 0;
  let match = pattern.exec(value);

  while (match) {
    output += markdown.utils.escapeHtml(value.slice(cursor, match.index));
    output += `<mark>${markdown.utils.escapeHtml(match[0])}</mark>`;
    cursor = match.index + match[0].length;
    if (match[0].length === 0) pattern.lastIndex += 1;
    match = pattern.exec(value);
  }

  return output + markdown.utils.escapeHtml(value.slice(cursor));
}

export function createMarkdownRenderer(highlight?: MarkdownHighlighter): MarkdownRenderer {
  const markdown = new MarkdownIt({
    breaks: false,
    html: false,
    linkify: true,
    typographer: false,
    highlight: highlight ? (source, language) => highlight(source, language) : undefined,
  });

  markdown.inline.ruler.before("html_inline", "safe_br", (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x3c) return false;

    const match = SAFE_BREAK_PATTERN.exec(state.src.slice(state.pos, state.posMax));
    if (!match) return false;

    if (!silent) state.push("hardbreak", "br", 0);
    state.pos += match[0].length;
    return true;
  });

  markdown.use(katex, {
    delimiters: "all",
    mathFence: true,
    output: "htmlAndMathml",
    strict: "ignore",
    throwOnError: false,
    trust: false,
  });

  const renderFence = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const language = fenceLanguage(token.info);
    const wrapped = language === "markdown" || language === "md" ? wrappedMarkdown(markdown, token.content) : undefined;
    if (wrapped?.table) return renderer.render(wrapped.table, options, env);
    const source = isMermaidLanguage(language) ? token.content : wrapped?.source;
    if (source !== undefined) {
      const escaped = markdown.utils.escapeHtml(source);
      return `<div class="mermaid-block" data-mermaid><pre class="mermaid-source"><code>${escaped}</code></pre></div>\n`;
    }
    return renderFence(tokens, index, options, env, renderer);
  };

  markdown.renderer.rules.text = (tokens, index, _options, env) =>
    renderHighlightedText(
      markdown,
      tokens[index].content,
      (env as RenderEnvironment | undefined)?.highlightTerm ?? ""
    );

  return (source, highlightTerm = "") => {
    const rendered = markdown.render(source, { highlightTerm });
    return DOMPurify.sanitize(rendered);
  };
}

const defaultRenderer = createMarkdownRenderer();

export function renderMarkdown(source: string, highlightTerm = ""): string {
  return defaultRenderer(source, highlightTerm);
}
