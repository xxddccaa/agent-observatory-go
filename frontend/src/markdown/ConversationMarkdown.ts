import { createTextVNode, defineComponent, h, type VNode } from "vue";

const MERMAID = "[data-mermaid]";

function markdownNodes(fragment: ParentNode, diagramOccurrences: Map<string, number>): VNode[] {
  const occurrences = new Map<string, number>();
  function key(value: string, counts = occurrences) {
    const occurrence = counts.get(value) ?? 0;
    counts.set(value, occurrence + 1);
    return `${occurrence}:${value}`;
  }

  return [...fragment.childNodes].map((node) => {
    if (!(node instanceof Element)) {
      const text = node.textContent ?? "";
      const vnode = createTextVNode(text);
      vnode.key = key(`text:${text}`);
      return vnode;
    }

    const attrs = Object.fromEntries([...node.attributes].map(({ name, value }) => [name, value]));
    if (node.matches(MERMAID)) {
      // Replacing or detaching a fullscreen node makes the browser exit fullscreen.
      return h(node.localName, {
        ...attrs,
        key: key(`diagram:${node.textContent ?? ""}`, diagramOccurrences),
        innerHTML: node.innerHTML,
      });
    }
    if (node.querySelector(MERMAID)) {
      return h(node.localName, { ...attrs, key: key(`container:${node.localName}`) }, markdownNodes(node, diagramOccurrences));
    }
    return h(node.localName, { ...attrs, key: key(`markup:${node.outerHTML}`), innerHTML: node.innerHTML });
  });
}

export default defineComponent({
  props: { html: { type: String, required: true } },
  setup(props) {
    return () => {
      if (!props.html.includes("data-mermaid")) return h("div", { innerHTML: props.html });
      const template = document.createElement("template");
      template.innerHTML = props.html;
      return h("div", markdownNodes(template.content, new Map()));
    };
  },
});
