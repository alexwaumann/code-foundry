/** Headings with the anchors that GitHub gives them, so that a document's own links find them. */

/** What is used of a node of the parsed document. */
interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }

/** "Run it, twice" is "run-it-twice". */
export const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

/** As the sanitizer puts before the ids a document gives: none of them is one of the page's own. */
const PREFIX = "user-content-";

const textOf = (node: Node): string => (node.type === "text" ? node.value ?? "" : (node.children ?? []).map(textOf).join(""));

export function rehypeHeadingIds() {
  return (tree: Node) => {
    const seen = new Map<string, number>();
    const visit = (node: Node) => {
      for (const child of node.children ?? []) {
        if (!/^h[1-6]$/.test(child.tagName ?? "")) { visit(child); continue; }
        const name = slug(textOf(child));
        const before = seen.get(name) ?? 0;
        seen.set(name, before + 1);
        if (name) (child.properties ??= {}).id ??= PREFIX + name + (before ? `-${String(before)}` : "");
      }
    };
    visit(tree);
  };
}

/** Shows what a link such as "#run-it" leads to, in the document that the link is in. */
export function showAnchor(link: Element, href: string): void {
  let name = href.slice(1);
  try {
    name = decodeURIComponent(name);
  } catch {
    // As typed.
  }
  if (!name) return;
  const names = new Set([name, PREFIX + name, PREFIX + name.toLowerCase()]);
  const root = link.closest(".cf-markdown") ?? link.ownerDocument;
  [...root.querySelectorAll("[id], a[name]")].find((el) => names.has(el.id) || names.has(el.getAttribute("name") ?? ""))?.scrollIntoView();
}
