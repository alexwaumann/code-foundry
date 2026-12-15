import type { PageOf } from "./usePageThread";

/**
 * What the File tab's footer leads with about Code Foundry: what the page in it may do, in
 * every state (docs/notes/page-ownership-gui.md, pages-tab-polish.md). `owner`: the thread is
 * named after the text (a page that acts for a thread other than the tab's); `strong`: the page
 * can use Code Foundry, so the text is in the text colour, not the footer's.
 */
export function pageFooterLead({ access, thread, actsFor }: Pick<PageOf, "thread" | "actsFor" | "access">): { text: string; owner: boolean; strong: boolean } {
  if (!access?.trusted) return { text: access?.trustRevision ? "Untrusted · Sandboxed" : "Sandboxed from Code Foundry", owner: false, strong: false };
  if (access.artifactSdk) return { text: "Trusted artifact", owner: false, strong: true };
  if (actsFor) return { text: "Trusted · Can use Code Foundry for", owner: true, strong: true };
  return { text: thread ? "Trusted · Can use Code Foundry for this thread" : "Trusted · Can use Code Foundry", owner: false, strong: true };
}
