/**
 * The paths in inline code of a document that has a `base`, as chips that open the file. Each
 * chip is checked once it comes on screen, all those at once in one file.viewable, so a long
 * document asks for what is read and not for every span in it. Until the answer, and for a
 * path where nothing the viewer shows is, the span stays code.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Tip } from "@/components/ui/tooltip";
import type { PathMatch } from "@/lib/pathChips";
import { client } from "./client";
import { candidates, PathChecks } from "./pathChecks";
import { useFind } from "./useFind";

const Checks = createContext<PathChecks | null>(null);

/** One document's answers, kept while it is drawn: a path is asked once, also when it is in the text many times. */
export function PathsOf({ children }: { children: ReactNode }) {
  const [checks] = useState(() => new PathChecks());
  return <Checks.Provider value={checks}>{children}</Checks.Provider>;
}

/** Whether the element has come on screen. Where nothing can tell, it has. */
function useSeen(el: HTMLElement | null): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!el || seen) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true); });
    io.observe(el);
    return () => { io.disconnect(); };
  }, [el, seen]);
  return seen;
}

export interface PathCodeProps {
  match: PathMatch;
  /** The document's folder, and its checkout: where a relative path is looked for. */
  base: string;
  checkout: string | undefined;
  onError: ((error: string) => void) | undefined;
}

/** Inline code that names a file: a chip once the app says the viewer shows it. */
export function PathCode({ match, base, checkout, onError }: PathCodeProps) {
  const checks = useContext(Checks);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const seen = useSeen(el);
  const tries = candidates(match.path, base, checkout);
  const key = tries.join("\0");
  useEffect(() => {
    if (seen && checks && key) checks.want(key.split("\0"));
  }, [seen, checks, key]);
  const answers = useSyncExternalStore(checks?.subscribe ?? noSubscribe, () => (checks ? tries.map((p) => checks.answer(p) ?? "").join("\0") : ""));
  const path = tries[answers.split("\0").indexOf("viewable")];
  if (path === undefined) return <code ref={setEl}>{match.text}</code>;
  return <Chip match={match} path={path} onError={onError} />;
}

const noSubscribe = () => () => undefined;

function Chip({ match, path, onError }: { match: PathMatch; path: string; onError: ((error: string) => void) | undefined }) {
  const open = () => {
    onError?.("");
    void client.invoke("file.open", { path, ...(match.line !== undefined && { line: match.line }), ...(match.endLine !== undefined && { endLine: match.endLine }) }).then((result) => {
      if (!result.ok && result.code !== "cancelled") onError?.(result.error);
    });
  };
  const press = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    open();
  };
  const suffix = match.text.slice(match.path.length);
  const name = match.path.slice(match.path.lastIndexOf("/") + 1);
  // The name shows, as on the app's chips, and ⌘F still finds the path as written, folders and
  // all: the app's find reads only what is drawn, so the chip tells it its text.
  const chip = useRef<HTMLSpanElement>(null);
  useFind(chip, { texts: () => [match.text], element: () => chip.current, reveal: () => undefined });
  return (
    <Tip label={path + suffix}>
      <span ref={chip} role="button" tabIndex={0} className={CHIP} data-path={match.path} onClick={press}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") press(e); }}>
        <FileIcon />
        <span className="flex min-w-0 items-center">
          {/* Cut at the start, so that the end of the name stays. */}
          <span className="min-w-0 truncate [direction:rtl]"><bdi>{name}</bdi></span>
          {suffix && <span className="shrink-0 text-cf-text-muted">{suffix}</span>}
        </span>
      </span>
    </Tip>
  );
}

/** The app's file tag (components/compose/tagStyle, components/thread/PathChip), in the app's colour names; the monospace is code.css's class, so that ui.css need not carry Tailwind's own for every page. */
const CHIP =
  "relative mx-px inline-flex h-[1.41em] max-w-72 cursor-pointer items-center gap-[0.33em] rounded-md border px-[0.5em] align-middle cf-diff-mono text-body-sm leading-none font-normal select-text " +
  "[--chip-accent:var(--cf-info)] border-[color-mix(in_oklab,var(--chip-accent)_34%,var(--cf-border))] bg-[color-mix(in_oklab,var(--chip-accent)_11%,transparent)] text-[color-mix(in_oklab,var(--chip-accent)_22%,var(--cf-text))] " +
  "hover:border-[color-mix(in_oklab,var(--chip-accent)_48%,var(--cf-border))] hover:bg-[color-mix(in_oklab,var(--chip-accent)_17%,transparent)] focus-visible:outline-2 focus-visible:outline-cf-focus/60";

/** lucide's file-text, drawn here: an import of the icons would split icons.js. */
function FileIcon() {
  return (
    <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-[1em] shrink-0 opacity-70">
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}
