/**
 * Quote matching for search.report, as internal/store/thread/search_render.go does it: a
 * reply's rendered text with each character mapped to the source character it came from,
 * so the part of the source a quote matched can be read rendered (renderedQuote). The
 * daemon reads a reply as the GUI's lib/markdownText does (the same parse and the same
 * reading of the tree), so this walks lib/markdownText's tree with the source positions
 * hast keeps. Indices are UTF-16 code units throughout (the daemon's are runes; only the
 * quote's length, counted by the caller, reads either way).
 */
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import type { HastNode } from "../src/lib/inlineHtml";
import { remarkPlugins, threadRehypePlugins } from "../src/lib/markdownPlugins";
import { CHIP_PROP, linkPath, matchPath } from "../src/lib/pathChips";

/** Text with, for each character, the index of the source character it came from. */
export interface Mapped {
  r: string[];
  at: number[];
}

const str = (m: Mapped) => m.r.join("");
const isSpace = (c: string) => /\s/.test(c);

function identity(s: string): Mapped {
  const r = s.split("");
  return { r, at: r.map((_, i) => i) };
}

/** White space runs as one space and none at the ends. */
function squeeze(m: Mapped): Mapped {
  const out: Mapped = { r: [], at: [] };
  let space = false;
  m.r.forEach((c, i) => {
    if (isSpace(c)) {
      space = out.r.length > 0;
      return;
    }
    if (space) {
      out.r.push(" ");
      out.at.push(m.at[i - 1] ?? 0);
      space = false;
    }
    out.r.push(c);
    out.at.push(m.at[i] ?? 0);
  });
  return out;
}

/** [text](target) at r[i]: the text's end (the ]) and the link's end. */
function linkAt(r: string[], i: number): { textEnd: number; end: number } | null {
  let j = i + 1;
  while (j < r.length && r[j] !== "]") j++;
  if (j + 1 >= r.length || r[j + 1] !== "(") return null;
  let k = j + 2;
  while (k < r.length && r[k] !== ")") k++;
  if (k >= r.length) return null;
  return { textEnd: j, end: k + 1 };
}

const MARKERS = "*_`#>";

/** quoteForm with the map: links as their text, without the markers * _ ` # >, white space runs as one space. */
function formMapped(m: Mapped): Mapped {
  const out: Mapped = { r: [], at: [] };
  const keep = (j: number) => {
    const c = m.r[j] ?? "";
    if (!MARKERS.includes(c)) {
      out.r.push(c);
      out.at.push(m.at[j] ?? 0);
    }
  };
  for (let i = 0; i < m.r.length; i++) {
    if (m.r[i] === "[") {
      const l = linkAt(m.r, i);
      if (l) {
        for (let j = i + 1; j < l.textEnd; j++) keep(j);
        i = l.end - 1;
        continue;
      }
    }
    keep(i);
  }
  return squeeze(out);
}

/** s as a model may quote rendered markdown (quoteForm). */
export function quoteForm(s: string): string {
  return str(formMapped(identity(s)));
}

// lib/markdownText's processor and its block sets.
const processor = unified().use(remarkParse).use(remarkPlugins).use(remarkRehype, { allowDangerousHtml: true }).use(threadRehypePlugins);
const BLOCKS = new Set(["p", "li", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "tr", "td", "th", "ul", "ol", "table", "div", "dd", "dt", "hr"]);
const CONTAINERS = new Set(["ul", "ol", "table", "thead", "tbody", "tfoot", "tr", "blockquote", "div", "section"]);

type Node = HastNode & { position?: { start?: { offset?: number }; end?: { offset?: number } } };

const span = (n: Node): [number, number] | null => {
  const s = n.position?.start?.offset;
  const e = n.position?.end?.offset;
  return s === undefined || e === undefined ? null : [s, e];
};

/** A node's text with where each character came from: found in the source after `from` (within its own span when it has one), else spread over its span, else at `from`. */
function placed(src: string, value: string, n: Node, from: number): number[] {
  const sp = span(n);
  const lo = sp ? Math.max(sp[0], 0) : from;
  const k = src.indexOf(value, lo);
  if (k >= 0 && (!sp || k + value.length <= sp[1])) return value.split("").map((_, i) => k + i);
  if (sp && sp[1] > sp[0]) return value.split("").map((_, i) => sp[0] + Math.min(sp[1] - sp[0] - 1, Math.floor((i * (sp[1] - sp[0])) / Math.max(value.length, 1))));
  return value.split("").map(() => from);
}

class Builder {
  out: Mapped = { r: [], at: [] };
  /** The source just read. */
  cursor = 0;
  private block: object | null = null;
  constructor(private readonly src: string) {}

  add(value: string, n: Node, block: object, parent: string | null, at?: number[]): void {
    if (value === "") return;
    if (/^\s*$/.test(value) && (parent === null || CONTAINERS.has(parent))) return;
    const where = at ?? placed(this.src, value, n, this.cursor);
    if (this.block !== null && block !== this.block && this.out.r.length > 0 && this.out.r.at(-1) !== "\n") {
      this.out.r.push("\n");
      this.out.at.push(where[0] ?? this.cursor);
    }
    this.block = block;
    value.split("").forEach((c, i) => {
      this.out.r.push(c);
      this.out.at.push(where[i] ?? this.cursor);
    });
    this.cursor = Math.max(this.cursor, (where.at(-1) ?? this.cursor) + 1);
  }
}

function textOf(n: HastNode): string {
  if (n.type === "text") return n.value ?? "";
  return (n.children ?? []).map(textOf).join("");
}

/** A chip's text (a path, perhaps trimmed) placed on the node's own source. */
function chipAt(src: string, text: string, n: Node, from: number): number[] {
  const raw = textOf(n);
  const at = placed(src, raw, n, from);
  const k = raw.indexOf(text);
  if (k >= 0) return text.split("").map((_, i) => at[k + i] ?? from);
  // A link chip reads its target as a path: on the link text's last character.
  const last = at.at(-1) ?? from;
  return text.split("").map(() => last);
}

function walk(n: Node, block: object, parent: string | null, b: Builder, src: string): void {
  if (n.type === "text") {
    b.add(n.value ?? "", n, block, parent);
    return;
  }
  if (n.type !== "element" && n.type !== "root") return;
  const tag = n.tagName ?? null;
  const own = tag !== null && BLOCKS.has(tag) ? n : block;
  switch (tag) {
    case "pre": {
      const code = (n.children?.find((c) => c.type === "element" && c.tagName === "code") ?? n) as Node;
      const text = textOf(code).replace(/\n$/, "");
      b.add(text, code.children?.[0] ?? code, own, "code");
      return;
    }
    case "code": {
      const t = textOf(n);
      const m = !t.includes("\n") ? matchPath(t.trim(), "code") : null;
      const text = m ? m.text : t;
      b.add(text, n, own, tag, chipAt(src, text, n, b.cursor));
      return;
    }
    case "a": {
      const href = n.properties?.href;
      const m = typeof href === "string" ? linkPath(href) : null;
      if (m) {
        b.add(m.text, n, own, tag, chipAt(src, m.text, n, b.cursor));
        return;
      }
      break;
    }
    case "span": {
      const token = n.properties?.[CHIP_PROP];
      if (typeof token === "string") {
        const text = matchPath(token, "prose")?.text ?? textOf(n);
        b.add(text, n, own, tag, chipAt(src, text, n, b.cursor));
        return;
      }
      break;
    }
    case "img":
    case "input":
      return;
  }
  for (const c of (n.children ?? []) as Node[]) walk(c, own, tag, b, src);
}

/** A reply's markdown as its rendered text reads (lib/markdownText), mapped onto the source. */
export function renderedText(src: string): Mapped {
  if (src === "") return { r: [], at: [] };
  const tree = processor.runSync(processor.parse(src)) as unknown as Node;
  const b = new Builder(src);
  walk(tree, tree, null, b, src);
  return b.out;
}

/** squeeze(renderedText(src)) as a string: a reply as it reads. */
export function readsRendered(src: string): string {
  return str(squeeze(renderedText(src)));
}

/**
 * quoteSpan: where quote q (cleanQuote'd) is in src as source indices [from, to): for a
 * reply in the rendered text first, else as it is (white space aside), else in quoteForm on
 * both sides, else (a reply) in the rendered text in quoteForm on both sides. null when in none.
 */
export function quoteSpan(src: string, q: string, markdown: boolean): { from: number; to: number } | null {
  const flat = squeeze(identity(src));
  const rendered = markdown ? squeeze(renderedText(src)) : null;
  const tries: (() => [Mapped, string])[] = [];
  if (rendered) tries.push(() => [rendered, q]);
  tries.push(
    () => [flat, q],
    () => [formMapped(flat), quoteForm(q)],
  );
  if (rendered) tries.push(() => [formMapped(rendered), quoteForm(q)]);
  for (const t of tries) {
    const [m, want] = t();
    if (want === "") continue;
    const k = str(m).indexOf(want);
    if (k >= 0) return { from: m.at[k] ?? 0, to: (m.at[k + want.length - 1] ?? 0) + 1 };
  }
  return null;
}

/** renderedQuote: the part [from, to) of src as it reads (rendered for a reply), white space runs as one space. */
export function renderedQuote(src: string, from: number, to: number, markdown: boolean): string {
  const m = markdown ? renderedText(src) : identity(src);
  let out = "";
  m.r.forEach((c, i) => {
    const at = m.at[i] ?? -1;
    if (at >= from && at < to) out += c;
  });
  return out.split(/\s+/).filter(Boolean).join(" ");
}
