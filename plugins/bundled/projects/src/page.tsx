import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "@cf/icons";
import { view } from "@cf/view";

/** Which page shows: the index, a project's or a workspace's. */
export interface Place {
  project?: string;
  workspace?: string;
}

/** Moves to another page (the index with neither), after a click or key press in this one. */
export const GoContext = createContext<(to: Place) => void>(() => undefined);
export const useGo = () => useContext(GoContext);
/**
 * Moves this page's own tab, for a move that no click in the page started: the app's commands act
 * on the current space and take a click, so such a move through them could land in another
 * space's tab, or be refused and leave the page where it was.
 */
export const PlaceContext = createContext<(to: Place) => void>(() => undefined);
export const usePlace = () => useContext(PlaceContext);

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(1200);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const resize = () => measure(node.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

type Kept = { scroll?: Record<string, number> };

const kept = (): Kept => {
  const d = view.getSnapshot()?.draft;
  return d && typeof d === "object" ? (d as Kept) : {};
};

/**
 * A page starts where it was scrolled to when it was last shown in this tab. The tab's draft keeps
 * the place, so it outlasts the document that the app lets go of after a while behind others. The
 * document scrolls, as the page library's list needs: the place is taken again as the rows arrive,
 * until it is reached or the user scrolls.
 */
function usePageScroll(key: string) {
  useLayoutEffect(() => {
    const root = document.scrollingElement ?? document.documentElement;
    let pending = kept().scroll?.[key] ?? 0;
    let ours = false;
    // The document is shared by the pages: one without a kept place starts at the top.
    if (pending <= 0 && root.scrollTop > 0) window.scrollTo(0, 0);
    const restore = () => {
      if (pending <= 0) return;
      ours = true;
      window.scrollTo(0, pending);
      if (Math.abs(root.scrollTop - pending) < 1) pending = 0;
    };
    restore();
    const grown = new ResizeObserver(restore);
    grown.observe(document.body);
    // A place the content never reaches again is given up.
    const giveUp = window.setTimeout(() => { pending = 0; }, 2000);
    let timer = 0;
    let at = root.scrollTop;
    const save = () => {
      timer = 0;
      void view.rememberDraft({ scroll: { ...kept().scroll, [key]: at } });
    };
    const onScroll = () => {
      if (ours) ours = false;
      else pending = 0;
      at = root.scrollTop;
      clearTimeout(timer);
      timer = window.setTimeout(save, 150);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      grown.disconnect();
      clearTimeout(giveUp);
      window.removeEventListener("scroll", onScroll);
      // A move to another page right after a scroll keeps the place too.
      if (timer) {
        clearTimeout(timer);
        save();
      }
    };
  }, [key]);
}

/**
 * The list takes the keyboard as its page opens, while the page has it, and when the page is given
 * it without a press. A press gives it to what was pressed: taken by the list, it would close a
 * menu that the press had just opened.
 */
export function useTakesFocus(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    // The focus a press brings comes in the press's own task.
    let pressed = false;
    const press = () => {
      pressed = true;
      setTimeout(() => { pressed = false; });
    };
    const take = () => {
      const active = document.activeElement;
      if (!pressed && (!active || active === document.body)) ref.current?.focus({ preventScroll: true });
    };
    if (document.hasFocus()) take();
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("focus", take);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("focus", take);
    };
  }, [ref]);
}

/**
 * A page: its 44px header, which stays at the top, then the content column. `contentRef` measures
 * the content's width. `gap`: the header's, gap-3 on the index and gap-2 on a page, as the app's.
 */
export function Page({ pageKey, header, label, contentRef, gap = "gap-2", children }: { pageKey: string; header: ReactNode; label: string; contentRef: React.RefObject<HTMLDivElement | null>; gap?: string; children: ReactNode }) {
  usePageScroll(pageKey);
  return (
    <section className="flex flex-col" aria-label={label}>
      <header className={`pane-header flex shrink-0 items-center border-b border-cf-divider px-5 ${gap}`}>{header}</header>
      <div ref={contentRef} className="px-5 py-4">{children}</div>
    </section>
  );
}

/** "Projects ›": back to the index. */
export function Crumb() {
  const go = useGo();
  return (
    <>
      <button type="button" className="crumb shrink-0 rounded-sm text-body-sm text-cf-text-muted" onClick={() => go({})}>Projects</button>
      <ChevronRight className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
    </>
  );
}

/** A page shown for something that went goes back to the index; only once it was there, as one just added comes after its page. */
export function useGoneToIndex(loaded: boolean, exists: boolean) {
  const go = usePlace();
  const [seen, setSeen] = useState(exists);
  if (exists && !seen) setSeen(true);
  useEffect(() => {
    if (loaded && seen && !exists) go({});
  }, [loaded, seen, exists, go]);
}
