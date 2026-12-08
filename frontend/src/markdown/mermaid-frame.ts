import type { MermaidConfig } from "mermaid";
import type { MermaidFrame } from "./mermaid-frame-client";

const MAX_SOURCE_LENGTH = 65536;
const MAX_EDGES = 600;
const config: MermaidConfig = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  theme: "dark",
  layout: "dagre",
  maxTextSize: MAX_SOURCE_LENGTH,
  maxEdges: MAX_EDGES,
  suppressErrorRendering: true,
  arrowMarkerAbsolute: false,
};

const DIAGRAMS_WITHOUT_EDGES = new Set([
  "pie", "quadrantChart", "xychart", "packet", "radar", "venn", "treemap", "kanban", "timeline", "info",
]);

interface DiagramDB {
  extract?: (statements: unknown) => void;
  getRootDocV2?: () => unknown;
  getData?: () => { edges?: unknown[] };
  getEdges?: () => unknown[];
  getRelations?: () => unknown[];
  getMessages?: () => unknown[];
  getGraph?: () => { links?: unknown[] };
  getTasks?: () => unknown[];
  getCommits?: () => Map<string, { parents: unknown[] }>;
}

function countDiagramEdges(type: string, db: DiagramDB): number {
  if (DIAGRAMS_WITHOUT_EDGES.has(type)) return 0;
  if (type === "stateDiagram") db.extract?.(db.getRootDocV2?.());
  if (type === "gitGraph" && db.getCommits) {
    let edges = 0;
    for (const commit of db.getCommits().values()) edges += commit.parents.length;
    return edges;
  }
  // The sequence message count bounds its arrows, including those in nested sections.
  const edges = type === "sequence" ? db.getMessages?.() : type === "sankey" ? db.getGraph?.().links :
    type === "gantt" || type === "journey" ? db.getTasks?.() :
    db.getData?.().edges ?? db.getEdges?.() ?? db.getRelations?.();
  return Array.isArray(edges) ? edges.length : Infinity;
}

export function installMermaidFrame(frame: MermaidFrame) {
  let library: Promise<typeof import("mermaid")["default"]> | undefined;
  let diagramId = 0;
  frame.drawMermaidSvg = async (source) => {
    if (source.length > MAX_SOURCE_LENGTH) throw new Error("Diagram source is too long");
    library ??= import("mermaid").then(({ default: mermaid }) => {
      // The preflight and draw must see the same config when parsing user directives.
      mermaid.initialize({
        ...config,
        secure: [...Object.keys(mermaid.mermaidAPI.defaultConfig), "dompurifyConfig", "themeCSS"],
      });
      return mermaid;
    }).catch((error) => {
      library = undefined;
      throw error;
    });
    const mermaid = await library;
    const { type, db } = await mermaid.mermaidAPI.getDiagramFromText(source);
    if (countDiagramEdges(type, db as DiagramDB) > MAX_EDGES) {
      throw new Error("Diagram exceeds the render budget");
    }
    const id = `observatory-mermaid-${++diagramId}`;
    try {
      const { svg } = await mermaid.render(id, source);
      return svg;
    } finally {
      frame.document.getElementById(`d${id}`)?.remove();
    }
  };
}

if (window !== window.parent) installMermaidFrame(window);
