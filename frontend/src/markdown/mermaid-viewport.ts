import { copyMermaidSnapshot, type MermaidSnapshotView } from "./mermaid-image";

interface Point {
  x: number;
  y: number;
}

export function attachMermaidViewport(canvas: HTMLElement, image: HTMLImageElement, controls: HTMLElement) {
  const width = image.width;
  const height = image.height;
  const pointers = new Map<number, Point>();
  let view: (Point & { scale: number }) | undefined;

  const zoomOut = control("−", "Zoom out", () => zoom(currentScale() / 1.25));
  const fit = control("Fit", "Fit diagram", () => reset());
  const actual = control("1:1", "Actual size", () => reset(1));
  const zoomIn = control("+", "Zoom in", () => zoom(currentScale() * 1.25));
  controls.append(zoomOut, fit, actual, zoomIn);
  fit.setAttribute("aria-pressed", "true");

  function control(label: string, title: string, action: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", action);
    return button;
  }

  function fitScale() {
    const inset = Number.parseFloat(getComputedStyle(canvas).getPropertyValue("--mermaid-inset")) || 16;
    return Math.min(1, Math.max(1, canvas.clientWidth - 2 * inset) / width, Math.max(1, canvas.clientHeight - 2 * inset) / height);
  }

  function currentScale() {
    return view?.scale ?? fitScale();
  }

  function manualView() {
    return view ??= { x: 0, y: 0, scale: fitScale() };
  }

  function clampPan(value: number, viewportSize: number, imageSize: number) {
    const pad = Math.min(48, viewportSize / 4, imageSize / 4);
    const bound = Math.abs(viewportSize - imageSize) / 2 + pad;
    return Math.max(-bound, Math.min(bound, value));
  }

  function paint() {
    const manual = view;
    canvas.classList.toggle("is-manual", !!manual);
    fit.setAttribute("aria-pressed", String(!manual));
    if (!manual) {
      image.style.removeProperty("transform");
      return;
    }
    const w = width * manual.scale;
    const h = height * manual.scale;
    manual.x = clampPan(manual.x, canvas.clientWidth, w);
    manual.y = clampPan(manual.y, canvas.clientHeight, h);
    image.style.transform = `translate3d(${manual.x - w / 2}px, ${manual.y - h / 2}px, 0) scale(${manual.scale})`;
  }

  function reset(scale?: number) {
    view = scale === undefined ? undefined : { x: 0, y: 0, scale };
    paint();
  }

  function zoom(target: number, origin: Point = { x: 0, y: 0 }, previousOrigin = origin) {
    const current = manualView();
    const scale = Math.max(Math.min(0.15, fitScale()), Math.min(6, target));
    const ratio = scale / current.scale;
    current.x = origin.x - (previousOrigin.x - current.x) * ratio;
    current.y = origin.y - (previousOrigin.y - current.y) * ratio;
    current.scale = scale;
    paint();
  }

  function pan(dx: number, dy: number) {
    if (!dx && !dy) return;
    const current = manualView();
    current.x += dx;
    current.y += dy;
    paint();
  }

  function relative(point: Point) {
    const rect = canvas.getBoundingClientRect();
    return { x: point.x - rect.left - rect.width / 2, y: point.y - rect.top - rect.height / 2 };
  }

  const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const fullscreen = () => !!document.fullscreenElement?.contains(canvas);

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointers.size === 2 || (event.pointerType === "touch" && !fullscreen())) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    canvas.classList.add("is-dragging");
  });

  canvas.addEventListener("pointermove", (event) => {
    const before = pointers.get(event.pointerId);
    if (!before) return;
    const after = { x: event.clientX, y: event.clientY };
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    pointers.set(event.pointerId, after);
    if (!other) {
      pan(after.x - before.x, after.y - before.y);
      return;
    }
    const previousDistance = distance(before, other);
    if (previousDistance > 0) {
      zoom(currentScale() * distance(after, other) / previousDistance, relative(midpoint(after, other)), relative(midpoint(before, other)));
    }
  });

  const release = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (!pointers.size) canvas.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("lostpointercapture", release);

  canvas.addEventListener("wheel", (event) => {
    if (!event.deltaY || (!fullscreen() && !event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
    const factor = Math.exp(Math.max(-1, Math.min(1, -delta / 500)));
    zoom(currentScale() * factor, relative({ x: event.clientX, y: event.clientY }));
  }, { passive: false });

  canvas.addEventListener("keydown", (event) => {
    switch (event.key) {
      case "ArrowUp": pan(0, -40); break;
      case "ArrowDown": pan(0, 40); break;
      case "ArrowLeft": pan(-40, 0); break;
      case "ArrowRight": pan(40, 0); break;
      case "+": case "=": zoom(currentScale() * 1.25); break;
      case "-": zoom(currentScale() / 1.25); break;
      case "0": reset(); break;
      case "1": reset(1); break;
      default: return;
    }
    event.preventDefault();
  });

  function snapshotView(): MermaidSnapshotView {
    return { scale: currentScale(), x: view?.x ?? 0, y: view?.y ?? 0 };
  }

  return {
    paint,
    copy: () => copyMermaidSnapshot(canvas, image, snapshotView()),
  };
}
