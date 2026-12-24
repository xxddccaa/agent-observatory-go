export interface MermaidSnapshotView {
  scale: number;
  x: number;
  y: number;
}

export async function copyMermaidSnapshot(
  canvas: HTMLElement,
  image: HTMLImageElement,
  view: MermaidSnapshotView,
  clipboard: Pick<Clipboard, "write"> = navigator.clipboard,
) {
  if (!clipboard || typeof clipboard.write !== "function" || typeof ClipboardItem === "undefined") {
    throw new Error("Image clipboard is unavailable in this browser");
  }
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height || !image.complete || !image.naturalWidth) {
    throw new Error("Diagram is not ready to copy");
  }

  const output = document.createElement("canvas");
  const pixelRatio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  output.width = Math.round(width * pixelRatio);
  output.height = Math.round(height * pixelRatio);
  const context = output.getContext("2d");
  if (!context) throw new Error("Could not create the diagram image");
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.fillStyle = getComputedStyle(canvas).backgroundColor || "#ffffff";
  context.fillRect(0, 0, width, height);
  const drawWidth = image.width * view.scale;
  const drawHeight = image.height * view.scale;
  context.drawImage(image, (width - drawWidth) / 2 + view.x, (height - drawHeight) / 2 + view.y, drawWidth, drawHeight);
  const png = await new Promise<Blob>((resolve, reject) => {
    output.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not encode the diagram image")), "image/png");
  });
  await clipboard.write([new ClipboardItem({ "image/png": png })]);
}
