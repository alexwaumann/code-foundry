import { useContext, useLayoutEffect, useRef } from "react";
import { HoldTopContext } from "./context";
import "./replyVisual.css";

// Parse in a template's inert document. Never insert, clone or serialize parsed
// nodes into the app. Only construct known elements, geometry and literal text.
// In particular no IDs, classes, URLs, event attributes or app data attributes.
const html = new Set("article section header footer main figure figcaption div span p br hr b strong i em u s small sup sub mark code pre h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption details summary".split(" "));
const svg = new Set("svg g path rect line circle ellipse polygon polyline text tspan title desc".split(" "));
const geometry = new Set("viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry dx dy width height d points transform stroke-width stroke-dasharray stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity text-anchor dominant-baseline font-size font-weight".split(" "));
const styles = new Set(("display flex flex-grow flex-shrink flex-basis flex-wrap flex-direction justify-content align-items align-self gap row-gap column-gap grid-template-columns grid-column grid-row " +
  "width max-width height min-height margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left " +
  "color background-color border border-top border-bottom border-left border-right border-color border-radius border-width border-style " +
  "text-align font-weight font-style font-size line-height letter-spacing opacity fill stroke").split(" "));

// Restrict functions as well as properties. SVG paint in particular accepts
// external URLs. No CSS escapes, comments, custom properties or arbitrary vars.
function safeValue(value: string): boolean {
  const literal = value.replace(/var\(--cf-[a-z0-9-]+\)/g, "").replace(/\b(?:rgb|rgba|hsl|hsla|minmax|repeat|calc|clamp|min|max)\(/gi, "");
  return /^[a-zA-Z0-9 #.,%+*)-]*$/.test(literal);
}

function decorate(el: HTMLElement | SVGElement, src: Element) {
  for (const { name, value } of src.attributes) {
    if (el instanceof SVGElement && geometry.has(name)) el.setAttribute(name, value);
    if ((name === "fill" || name === "stroke") && safeValue(value)) el.style.setProperty(name, value);
    if (name === "aria-label" || name === "title") el.setAttribute(name, value);
    if (name === "open" && el instanceof HTMLDetailsElement) el.open = true;
    if (name === "data-tab" || name === "data-tabs") el.setAttribute(name, value);
  }
  for (const declaration of (src.getAttribute("style") ?? "").split(";")) {
    const [key, raw] = declaration.split(":");
    const prop = key?.trim() === "background" ? "background-color" : key?.trim();
    const value = raw?.trim();
    if (prop && value && styles.has(prop) && safeValue(value)) el.style.setProperty(prop, value);
  }
}

function copyContent(src: ParentNode, dest: Element, depth = 0) {
  if (depth > 64) return;
  for (const child of src.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      dest.append(child.textContent ?? "");
      continue;
    }
    if (!(child instanceof Element)) continue;
    const tag = child.localName;
    const el = child.namespaceURI === "http://www.w3.org/2000/svg" && svg.has(tag)
      ? document.createElementNS("http://www.w3.org/2000/svg", tag)
      : html.has(tag) ? document.createElement(tag) : null;
    if (!el) continue;
    decorate(el, child);
    copyContent(child, el, depth + 1);
    dest.append(el);
  }
}

function tabs(group: Element) {
  const panels = Array.from(group.querySelectorAll<HTMLElement>(":scope > [data-tab]"));
  const first = panels[0];
  if (!first) return;
  const bar = document.createElement("div");
  bar.className = "visual-switch";
  const buttons = panels.map(panel => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = panel.dataset.tab ?? "";
    button.onclick = () => { select(panel); };
    bar.append(button);
    return button;
  });
  function select(active: HTMLElement) {
    panels.forEach((panel, i) => {
      panel.hidden = panel !== active;
      buttons[i]?.setAttribute("aria-pressed", String(panel === active));
    });
  }
  group.prepend(bar);
  select(first);
}

export function ReplyVisual({ id, markup, label }: { id: string; markup: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const holdTop = useContext(HoldTopContext);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const template = document.createElement("template");
    template.innerHTML = markup;
    root.replaceChildren();
    copyContent(template.content, root);
    root.querySelectorAll("[data-tabs]").forEach(tabs);
  }, [markup]);
  return (
    <div
      ref={ref}
      role="group"
      aria-label={label || "Reply visual"}
      data-reply-visual=""
      data-cite-item={id}
      className="text-body text-cf-text"
      onClickCapture={event => {
        // A disclosure opening near the bottom should stay under the pointer.
        // Citation reveal handles its own scroll and uses a synthetic click.
        if (event.isTrusted && event.target instanceof Element && event.target.closest("summary,button")) holdTop(event.currentTarget);
      }}
    />
  );
}
