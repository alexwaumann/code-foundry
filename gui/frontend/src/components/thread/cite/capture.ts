/**
 * Snapshot just the selected answer subtree. Recreate inert elements with their
 * resolved styles, never a live webview, the surrounding window, or remote URLs.
 * Using an SVG data URL (rather than a blob URL) keeps the WebKit canvas readable.
 */
const SVG = "http://www.w3.org/2000/svg";
const svgAttrs = new Set(
  "viewBox preserveAspectRatio x y dx dy x1 y1 x2 y2 width height rx ry cx cy r d points transform textLength pathLength".split(" "),
);
const ignored = new Set("script style link iframe object embed video audio canvas template noscript source".split(" "));
const props = (
  "display box-sizing width height padding margin border-top border-right border-bottom border-left border-radius background-color color opacity " +
  "font-family font-size font-weight font-style line-height letter-spacing text-align text-transform text-decoration " +
  "vertical-align white-space overflow-wrap word-break overflow visibility align-items align-self justify-content " +
  "flex-direction flex-wrap flex grid-template-columns grid-template-rows grid-column grid-row gap list-style-type " +
  "object-fit object-position fill fill-opacity stroke stroke-width stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin " +
  "text-anchor dominant-baseline border-collapse border-spacing table-layout"
).split(" ");

function copy(el: Element): Element {
  const svg = el.namespaceURI === SVG;
  const node = svg ? document.createElementNS(SVG, el.localName) : document.createElement(el.localName.includes("-") ? "div" : el.localName);
  const css = getComputedStyle(el);
  for (const name of props) {
    const value = css.getPropertyValue(name);
    if (value && !/url\s*\(/i.test(value)) node.style.setProperty(name, value);
  }
  if (svg) {
    for (const attr of el.attributes) if (svgAttrs.has(attr.name)) node.setAttribute(attr.name, attr.value);
  }
  if (el instanceof HTMLDetailsElement && el.open) node.setAttribute("open", "");
  if (el instanceof HTMLImageElement) {
    if (!el.complete || !el.naturalWidth) throw new Error("Image not yet loaded");
    const image = document.createElement("canvas");
    const rect = el.getBoundingClientRect();
    image.width = Math.max(1, Math.min(2048, Math.ceil(rect.width * 2)));
    image.height = Math.max(1, Math.min(2048, Math.ceil(rect.height * 2)));
    image.getContext("2d")?.drawImage(el, 0, 0, image.width, image.height);
    node.setAttribute("src", image.toDataURL());
  }
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) node.append(child.textContent ?? "");
    else if (child instanceof Element && !ignored.has(child.localName) && getComputedStyle(child).display !== "none") node.append(copy(child));
  }
  return node;
}

export async function captureRegion(el: Element, box: readonly [number, number, number, number]): Promise<File> {
  const bounds = el.getBoundingClientRect();
  const [x, y, w, h] = box;
  const width = bounds.width * w;
  const height = bounds.height * h;
  if (width < 1 || height < 1 || el.querySelectorAll("*").length > 6000) throw new Error("Select a smaller element or a visible area of the answer.");
  const scale = Math.min(2, 2048 / width, 2048 / height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const wrapper = document.createElement("div");
  wrapper.style.cssText = `width:${String(bounds.width)}px;height:${String(bounds.height)}px;overflow:hidden`;
  // Composite the actual theme layers from the window inward. An answer
  // can have several translucent surfaces behind a transparent chart.
  const layers: string[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) layers.push(getComputedStyle(p).backgroundColor);
  layers.push(getComputedStyle(document.body).getPropertyValue("--cf-surface"));
  for (const color of layers.reverse()) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const clone = copy(el) as HTMLElement | SVGElement;
  clone.style.margin = "0";
  clone.style.boxSizing = "border-box";
  clone.style.width = wrapper.style.width;
  clone.style.height = wrapper.style.height;
  if (clone.style.display === "inline") clone.style.display = "block";
  wrapper.append(clone);
  const content = new XMLSerializer().serializeToString(wrapper);
  const view = [bounds.width * x, bounds.height * y, width, height].join(" ");
  const doc = `<svg xmlns="${SVG}" width="${String(canvas.width)}" height="${String(canvas.height)}" viewBox="${view}" preserveAspectRatio="none"><foreignObject width="${String(bounds.width)}" height="${String(bounds.height)}">${content}</foreignObject></svg>`;
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(doc);
  await image.decode();
  ctx.drawImage(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/png");
  });
  if (!blob) throw new Error("Could not capture the selection.");
  return new File([blob], "citation.png", { type: "image/png" });
}
