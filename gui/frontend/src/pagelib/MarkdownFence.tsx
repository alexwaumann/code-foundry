import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Token } from "@/lib/highlight";
import { fitScrollbar } from "@/lib/scrollbarFit";

/** Copies text and says whether it did (copyText). Handed down: an import from here would split view.js. */
export type CopyText = (text: string) => Promise<boolean>;

/** How long the button says what came of a click, as the app's does. */
const SAID_MS = 1500;
/** The app's header button (thread/CodeActions over ui/button), whose module would split ui.js. */
export const HEAD_BUTTON =
  "inline-flex shrink-0 items-center justify-center whitespace-nowrap outline-none focus-visible:border-cf-focus focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 hover:bg-cf-control-hover active:bg-cf-control-active dark:hover:bg-cf-control-hover/50 rounded-md font-medium [&_svg:not([class*='size-'])]:size-3 h-5 gap-1 px-1.5 text-caption-sm text-cf-text-muted transition-none hover:text-cf-text has-[>svg]:px-1.5 [&_svg]:size-3";

type Said = "Copy" | "Copied" | "Failed";
const COLOUR: Record<Said, string> = { Copy: "", Copied: "text-cf-success-text", Failed: "text-cf-error-text" };

function CopyButton({ code, copy }: { code: string; copy: CopyText }) {
  const [said, setSaid] = useState<{ word: Said } | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => { setSaid(null); }, SAID_MS);
    return () => { clearTimeout(t); };
  }, [said]);
  const word = said?.word ?? "Copy";
  return (
    <button type="button" className={HEAD_BUTTON} aria-label={word === "Copy" ? "Copy code" : word}
      onClick={() => { void copy(code).then((ok) => { setSaid({ word: ok ? "Copied" : "Failed" }); }); }}>
      {/* lucide's check and copy. */}
      <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={word === "Copied" ? COLOUR.Copied : undefined}>
        {word === "Copied" ? <path d="M20 6 9 17l-5-5" /> : <><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>}
      </svg>
      {/* All the words in one cell, so the button is as wide as the longest and nothing moves. */}
      <span className="grid">
        {(["Copy", "Copied", "Failed"] as const).map((w) => <span key={w} className={`col-start-1 row-start-1 ${w === word ? COLOUR[w] : "invisible"}`}>{w}</span>)}
      </span>
    </button>
  );
}

/** Lines by their text, and the tokens of each. */
export interface Coloured {
  text: readonly string[];
  tokens: readonly Token[][];
}

let colours: Promise<typeof import("./code/fenceColours")> | undefined;
/** Asked for once: WebKit loads a module again for each import of it until the first is done. */
const loadColours = () => (colours ??= import("./code/fenceColours"));

/**
 * Changes how `code` is drawn, which keeps its text but not its nodes, and selects what was
 * selected in it again.
 */
function keepSelected(code: HTMLElement | null, change: () => void): void {
  const selection = document.getSelection();
  const range = code && selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!code || !selection || !range || range.collapsed || !range.intersectsNode(code)) { change(); return; }
  /** Where a point in the code is, in characters; null for one outside, which stays. */
  const charsTo = (node: Node, offset: number) => {
    if (!code.contains(node)) return null;
    const before = document.createRange();
    before.setStart(code, 0);
    before.setEnd(node, offset);
    return before.toString().length;
  };
  const at = (chars: number): [Node, number] => {
    const texts = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let left = chars;
    for (let text = texts.nextNode(); text instanceof Text; text = texts.nextNode()) {
      if (left <= text.length) return [text, left];
      left -= text.length;
    }
    return [code, code.childNodes.length];
  };
  const ends = [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]] as const;
  const [anchor, focus] = ends.map(([node, offset]) => ({ node: node ?? code, offset, chars: node && charsTo(node, offset) }));
  flushSync(change);
  if (!anchor || !focus) return;
  const [from, to] = [anchor, focus].map(({ node, offset, chars }): [Node, number] => (chars === null ? [node, offset] : at(chars)));
  if (from && to) selection.setBaseAndExtent(...from, ...to);
}

/** The block's colours, as far as they are there. They load with the first block that can have some. */
function useColours(lang: string, code: string, drawn: RefObject<HTMLElement | null>): Coloured | null {
  const [coloured, setColoured] = useState<Coloured | null>(null);
  useEffect(() => {
    if (!lang) return;
    let live = true;
    // Without them the text stays plain.
    void loadColours().then(({ colourIn }) => colourIn(code, lang, PIECE, () => live, (change) => { keepSelected(drawn.current, () => { setColoured(change); }); })).catch(() => undefined);
    return () => { live = false; };
  }, [lang, code, drawn]);
  return lang ? coloured : null;
}

/** Lines drawn as one: what a slice of the page's thread can put in, and lay out by itself. */
const PIECE = 100;
interface PieceProps {
  lines: readonly string[];
  /** The place of its first line in the block. */
  from: number;
  coloured: Coloured | null;
}

/** A line has colours while the one they were made for, at its place, reads the same. */
const tokensAt = ({ lines, from, coloured }: PieceProps, i: number) => (coloured?.text[from + i] === lines[i] ? coloured?.tokens[from + i] : undefined);

const Piece = memo(
  function Piece(props: PieceProps) {
    const { lines } = props;
    if (!lines.some((_, i) => tokensAt(props, i))) return lines.join("\n");
    return lines.map((text, i) => (
      <span key={i}>
        {tokensAt(props, i)?.map((t, n) => <span key={n} className={t.cls || undefined}>{t.text}</span>) ?? text}
        {i < lines.length - 1 ? "\n" : ""}
      </span>
    ));
  },
  (a, b) => a.lines.length === b.lines.length && a.lines.every((text, i) => text === b.lines[i] && tokensAt(a, i) === tokensAt(b, i)),
);

/** The code: plain text until its colours come, and a changed line until its own do. */
function Lines({ code, coloured }: { code: string; coloured: Coloured | null }) {
  const lines = useMemo(() => code.split("\n"), [code]);
  if (lines.length <= PIECE) return <Piece lines={lines} from={0} coloured={coloured} />;
  const pieces = [];
  for (let from = 0; from < lines.length; from += PIECE) {
    const last = from + PIECE >= lines.length;
    pieces.push(
      <span key={from} className="block">
        <Piece lines={lines.slice(from, from + PIECE)} from={from} coloured={coloured} />
        {last ? "" : "\n"}
      </span>,
    );
  }
  return pieces;
}

/** A fenced block as the app draws one (thread/Code's CodeBlock): its language and Copy over the code. */
export function Fence({ lang, code, copy }: { lang: string; code: string; copy: CopyText }) {
  const drawn = useRef<HTMLElement>(null);
  const coloured = useColours(lang, code, drawn);
  return (
    <div className="cf-code">
      <div className="cf-code-head">
        <span className="cf-code-lang min-w-0 flex-1 truncate text-caption-sm">{lang}</span>
        <CopyButton code={code} copy={copy} />
      </div>
      <pre ref={fitScrollbar} data-lang={lang || undefined}><code ref={drawn}><Lines code={code} coloured={coloured} /></code></pre>
    </div>
  );
}
