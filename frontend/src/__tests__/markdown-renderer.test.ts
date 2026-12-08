import { describe, expect, it } from "vitest";
import { createMarkdownRenderer, renderMarkdown } from "../markdown/render";

describe("renderMarkdown", () => {
  it("renders common Markdown while keeping raw HTML inert", () => {
    const html = renderMarkdown("## Result\n\n- **one**\n- `two`\n\n<script>alert(1)</script>");

    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("<strong>one</strong>");
    expect(html).toContain("<code>two</code>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders only br tags as hard breaks inside table cells", () => {
    const html = renderMarkdown(
      "| Metric | Description |\n| --- | --- |\n| Base | 基础画像与全局偏好召回率<br>(Base Persona & Global Preference Recall) |\n| Variants | one<br/>two<br />three |"
    );

    expect(html).toContain("基础画像与全局偏好召回率<br>");
    expect(html).toContain("(Base Persona &amp; Global Preference Recall)");
    expect(html).toMatch(/one<br>\s*two<br>\s*three/);
    expect(html).not.toContain("&lt;br&gt;");
  });

  it("keeps non-br HTML and code spans inert", () => {
    const html = renderMarkdown(
      '<span style="color:red">red</span>\n\n<br class="wide">\n\n`<br>`'
    );

    expect(html).not.toContain("<span");
    expect(html).not.toContain("<br class");
    expect(html).toContain("&lt;span");
    expect(html).toContain("&lt;br class=");
    expect(html).toContain("<code>&lt;br&gt;</code>");
  });

  it("renders both bracket and dollar display math", () => {
    const html = renderMarkdown(String.raw`
\[
\mathbb E[h(x_k)h(x_k)^\top]
\]

$$
\boxed{\text{EKF update}}
$$
`);

    expect(html.match(/class="katex-display"/g)).toHaveLength(2);
    expect(html).toContain("mathbb");
    expect(html).toContain("boxed");
  });

  it("highlights prose without corrupting formula output", () => {
    const html = renderMarkdown("Result: $x_k + 1$.", "result");

    expect(html).toContain("<mark>Result</mark>");
    expect(html).toContain('class="katex"');
  });

  it("creates an isolated renderer with the same safety and search behavior", () => {
    const renderer = createMarkdownRenderer();
    const html = renderer("## Result\n\nResult: $x_k + 1$.\n\n<script>alert(1)</script>", "result");

    expect(html).toContain("<h2><mark>Result</mark></h2>");
    expect(html).toContain("<mark>Result</mark>");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("passes fenced code to a custom highlighter while keeping math fences intact", () => {
    const renderer = createMarkdownRenderer((source, language) => {
      return `<pre data-language="${language}">${source}</pre>`;
    });
    const html = renderer('```python\nprint("hello")\n```\n\n```math\nx^2\n```');

    expect(html).toContain('<pre data-language="python">');
    expect(html).toContain('class="katex-display"');
  });

  it("keeps both diagram fence aliases as escaped source outside syntax highlighting", () => {
    const renderer = createMarkdownRenderer(() => { throw new Error("Expected a diagram fence"); });
    const source = 'sequenceDiagram\nA->>B: </code><img src="remote" onerror="alert(1)"> & text';
    const container = document.createElement("div");
    container.innerHTML = renderer(`result\n\n\`\`\`Mermaid\n${source}\n\`\`\`\n\n\`\`\`mmd\nflowchart TD\n\`\`\``, "result");

    expect(container.querySelector("mark")?.textContent).toBe("result");
    expect([...container.querySelectorAll("[data-mermaid] code")].map((code) => code.textContent))
      .toEqual([`${source}\n`, "flowchart TD\n"]);
    expect(container.querySelector("img, [onerror]")).toBeNull();
  });

  it("renders a flowchart wrapped in a Markdown fence while preserving mixed examples as source", () => {
    const source = 'flowchart TD\n  A["Start & check"] --> B[Done]';
    const diagram = ["```mermaid", source, "```"].join("\n");
    const wrap = (content: string) => ["````markdown", content, "````"].join("\n");
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown([
      wrap(diagram),
      wrap(`Here is a Markdown example.\n\n${diagram}`),
      wrap(`${diagram}\n\n[example]: https://example.com`),
      wrap(diagram.slice(0, -3)),
    ].join("\n\n"));

    expect([...container.querySelectorAll("[data-mermaid] code")].map((code) => code.textContent))
      .toEqual([`${source}\n`]);
    expect([...container.querySelectorAll(".language-markdown")]).toHaveLength(3);
  });

  it("renders a wrapped table, keeping mixed examples, code and raw HTML safe", () => {
    const table = "| Key | Value |\n| --- | --- |\n| evidence | `scope_hash` <img src=remote> |";
    const wrap = (source: string) => ["```markdown", source, "```"].join("\n");
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown([wrap(table), wrap(`${table}\n\nAdditional example prose`)].join("\n\n"), "evidence");

    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(container.querySelector("table mark")?.textContent).toBe("evidence");
    expect(container.querySelector("table code")?.textContent).toBe("scope_hash");
    expect(container.querySelector("table img")).toBeNull();
    expect(container.querySelector(".language-markdown")?.textContent).toContain("Additional example prose");
  });
});
