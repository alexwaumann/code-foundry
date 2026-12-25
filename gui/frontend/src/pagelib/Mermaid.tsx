import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { diagramTypeOf, messageSummary } from "@/components/mermaid/diagramInfo";
import { DiagramSvg } from "@/components/mermaid/DiagramSvg";
import { DIAGRAM_SLOTS, type DiagramPalette } from "@/components/mermaid/mermaidTheme";
import { lookOf, useDiagram } from "@/components/mermaid/useDiagram";

/** What is known of a diagram, for a line about it: "Flowchart · 9 nodes". */
export interface MermaidDetails {
  /** Its type as the app names it ("Flowchart", "Sequence diagram"), read from its text; null for one it does not know. */
  name: string | null;
  /** A flowchart's nodes, once it is drawn; null before, and for the other types, where a node is nothing to count. */
  nodes: number | null;
}

export interface MermaidProps {
  /** The diagram's text, as in a `.mmd` file or a ```mermaid fence. */
  text: string;
  /** Puts a "Show source" button beside the parser's message, when the diagram cannot be drawn. */
  onSource?: () => void;
  /** Hears what is known of the diagram: its type at once, and a flowchart's nodes once it is drawn. */
  onDetails?: (details: MermaidDetails) => void;
}

/**
 * The page's theme as a diagram takes it: the slots on its root (/cf/v1/theme.css, and what
 * the app sets there when the theme changes). One object for as long as they stay the same, so
 * that a render is cached under it.
 */
let palette: DiagramPalette | null = null;
let stale = true;
const heard = new Set<() => void>();
let stop: (() => void) | null = null;

function readPalette(): DiagramPalette {
  if (palette && !stale) return palette;
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const slots: Record<string, string> = {};
  for (const name of DIAGRAM_SLOTS) {
    const value = style.getPropertyValue(name).trim();
    if (value) slots[name] = value;
  }
  // The stylesheet and the app both say the scheme on the root; "light dark" before either has.
  const said = root.style.colorScheme || style.colorScheme;
  const scheme = said === "light" || said === "dark" ? said : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  const next: DiagramPalette = { id: "page", scheme, slots };
  if (!palette || JSON.stringify(palette) !== JSON.stringify(next)) palette = next;
  // Only a page that is told of changes may keep what it read.
  stale = heard.size === 0;
  return palette;
}

function follow(): () => void {
  const changed = () => {
    stale = true;
    for (const fn of heard) fn();
  };
  // The app sets the slots on the root's style; a page's own theme.css may come or go in its head.
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
  watch.observe(document.head, { childList: true });
  const media = matchMedia("(prefers-color-scheme: light)");
  media.addEventListener("change", changed);
  return () => {
    watch.disconnect();
    media.removeEventListener("change", changed);
  };
}

function subscribe(fn: () => void): () => void {
  heard.add(fn);
  stop ??= follow();
  stale = true;
  return () => {
    heard.delete(fn);
    if (heard.size > 0) return;
    stop?.();
    stop = null;
    stale = true;
  };
}

/** Draws `text` with the app's Mermaid in the page's theme (useDiagram, shared with the app). */
function usePageDiagram(text: string) {
  return useDiagram(text, lookOf(useSyncExternalStore(subscribe, readPalette)));
}

/** lucide's triangle-alert, drawn here: an import of the icons would split icons.js. */
function Warning() {
  return (
    <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-6 text-cf-error">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

/** The app's outline Button at size sm (components/ui/button), in the app's colour names: its module would split ui.js. */
export const SOURCE_BUTTON =
  "inline-flex shrink-0 items-center justify-center text-label text-inherit whitespace-nowrap transition-all outline-none focus-visible:border-cf-focus focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 border bg-cf-canvas shadow-xs hover:bg-cf-control-hover hover:text-cf-text active:bg-cf-control-active dark:border-cf-input dark:bg-cf-input/30 dark:hover:bg-cf-input/50 h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5";

/**
 * A Mermaid diagram as the app's File tab draws one: in the theme's colours, as wide as it is
 * given up to its natural size, and no less than 60% of it (past that it scrolls). Until it is
 * drawn, "Drawing…". When it cannot be drawn, the parser's message, with "Show source" when
 * `onSource` is given. Mermaid itself loads only when a page draws its first diagram.
 */
export function Mermaid({ text, onSource, onDetails }: MermaidProps) {
  const { result } = usePageDiagram(text);
  const nodes = result?.ok ? result.nodes : null;
  useEffect(() => {
    onDetails?.({ name: diagramTypeOf(text), nodes });
  }, [nodes, text, onDetails]);
  if (!result) return <div role="status" className="p-6 text-center text-caption">Drawing…</div>;
  if (!result.ok) {
    return (
      <div role="alert" className="flex flex-col items-center gap-2 p-6 text-center">
        <Warning />
        <p className="text-subheading">This diagram cannot be drawn</p>
        <pre className="max-w-full overflow-x-auto rounded-md bg-cf-surface-sunken px-3 py-2 text-left text-code whitespace-pre-wrap text-cf-text-secondary">{result.message}</pre>
        {onSource && (
          <button type="button" className={`${SOURCE_BUTTON} mt-1`} onClick={onSource}>
            {/* lucide's code, as the File tab's button has it. */}
            <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m16 18 6-6-6-6" />
              <path d="m8 6-6 6 6 6" />
            </svg>
            Show source
          </button>
        )}
      </div>
    );
  }
  return <DiagramSvg diagram={result} />;
}

/**
 * A ```mermaid fence in a `cf-markdown` document, as the app's File tab draws one
 * (components/mermaid/MermaidFence): the diagram in a frame, and until it is drawn the code
 * block it is. One that cannot be drawn stays the code block, with a line that says why; the
 * parser's whole message opens under it when the line is only its start.
 */
export function MermaidFence({ code, block }: { code: string; block: ReactNode }) {
  const { result, pending } = usePageDiagram(code);
  if (result?.ok) {
    return (
      <div className="cf-mermaid-fence my-3 overflow-x-auto rounded-lg border border-cf-border px-4 py-5" data-pending={pending || undefined}>
        <DiagramSvg diagram={result} />
      </div>
    );
  }
  if (!result || pending) return block;
  const summary = messageSummary(result.message);
  const note = `Diagram not drawn: ${summary}`;
  return (
    <div>
      {block}
      {summary === result.message ? (
        <p className="-mt-1 mb-3 text-caption" data-find-skip>{note}</p>
      ) : (
        <details className="-mt-1 mb-3 text-caption" data-find-skip>
          <summary className="cursor-pointer">{note}</summary>
          <pre className="mt-1 overflow-x-auto text-code whitespace-pre-wrap">{result.message}</pre>
        </details>
      )}
    </div>
  );
}

