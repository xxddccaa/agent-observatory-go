export interface MermaidFrame extends Window {
  drawMermaidSvg?: (source: string) => Promise<string>;
}

let frameReady: Promise<NonNullable<MermaidFrame["drawMermaidSvg"]>> | undefined;

export async function drawMermaidSvg(source: string): Promise<string> {
  frameReady ??= new Promise<NonNullable<MermaidFrame["drawMermaidSvg"]>>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts", "allow-same-origin");
    frame.title = "Mermaid renderer";
    frame.inert = true;
    frame.setAttribute("aria-hidden", "true");
    // SVG measurement needs a laid-out document even though the frame is never shown.
    frame.style.cssText = "position:fixed;left:-2000px;top:0;width:1280px;height:720px;visibility:hidden;pointer-events:none";
    const timeout = window.setTimeout(() => failed(), 8000);
    const failed = () => {
      window.clearTimeout(timeout);
      frame.remove();
      reject(new Error("Could not load the Mermaid renderer"));
    };
    frame.addEventListener("load", () => {
      window.clearTimeout(timeout);
      const draw = (frame.contentWindow as MermaidFrame | null)?.drawMermaidSvg;
      if (draw) resolve(draw);
      else failed();
    }, { once: true });
    frame.addEventListener("error", failed, { once: true });
    frame.src = `${import.meta.env.BASE_URL}mermaid-frame.html`;
    document.body.append(frame);
  }).catch((error) => {
    frameReady = undefined;
    throw error;
  });
  const draw = await frameReady;
  return draw(source);
}
