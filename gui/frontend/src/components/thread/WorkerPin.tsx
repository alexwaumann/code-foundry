import { type Ref, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { WorkersRow } from "@/lib/threadTimeline";
import { pinState } from "@/lib/workerPin";
import { cardTitle } from "@/lib/workerRuns";
import { CardHead, WorkerLineRow } from "./WorkerCard";

/**
 * The live worker card's title line as the thread's list draws it (lib/workerPin,
 * docs/notes/worker-card-under-header.md). The list puts it in a track from the card's
 * title line to its own end (TimelineList `stick`), where it is `position: sticky` under
 * the scroll area's top edge, 8px below it (--wpin-top; below the find bar while that is open): in the flow it lies
 * exactly over the card's own title, which stays empty, and once the card scrolls above
 * the browser holds it there while the card's lines go on under it. It never depends
 * on the card's row being mounted, which the virtualizer drops far off screen.
 *
 * Pinned, it shows a chevron at the right (the time moves left for it: CardHead) and is a
 * button: a click opens the card's lines under it, over the thread (the same lines: one
 * opens its thread); a second click, a scroll, Escape, a click elsewhere or the card coming
 * back into view folds them.
 */
export function WorkerPin({ row }: { row: WorkersRow }) {
  const ref = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [pinned, setPinned] = useState(false);
  const [open, setOpen] = useState(false);
  const listId = useId();

  // Where it is decides how it looks: read on every scroll, resize and change of the list's rows.
  const measure = useCallback(() => {
    const el = ref.current;
    const track = el?.parentElement;
    const scroller = el?.closest<HTMLElement>("[data-testid='thread-timeline']");
    if (!el || !track || !scroller) return;
    const card = scroller.querySelector<HTMLElement>("[data-pin-source]");
    const box = el.getBoundingClientRect();
    const s = pinState({ title: track.getBoundingClientRect().top, pin: box.top, height: el.querySelector<HTMLElement>(".wh")?.offsetHeight ?? box.height, cardBottom: card ? card.getBoundingClientRect().bottom : null });
    el.style.setProperty("--pin-r", `${String(s.radius)}px`);
    setPinned(s.pinned);
    // Back in the flow, the lines fold for good (pinned again later, they stay folded).
    if (!s.pinned) setOpen(false);
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    const el = ref.current;
    const scroller = el?.closest<HTMLElement>("[data-testid='thread-timeline']");
    const track = el?.parentElement;
    if (!scroller || !track) return;
    scroller.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    ro.observe(track);
    return () => {
      scroller.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, [measure]);

  const shown = open && pinned;
  useEffect(() => {
    if (!shown) return;
    const el = ref.current;
    const scroller = el?.closest<HTMLElement>("[data-testid='thread-timeline']");
    const fold = () => {
      setOpen(false);
    };
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !el?.contains(e.target)) fold();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      fold();
      toggleRef.current?.focus();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key, true);
    // The user's scroll (wheel, touch), not the list following new rows at the bottom.
    scroller?.addEventListener("wheel", fold, { passive: true });
    scroller?.addEventListener("touchmove", fold, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key, true);
      scroller?.removeEventListener("wheel", fold);
      scroller?.removeEventListener("touchmove", fold);
    };
  }, [shown]);

  return (
    <PinnedLine
      ref={ref}
      toggleRef={toggleRef}
      row={row}
      pinned={pinned}
      open={shown}
      listId={listId}
      onToggle={() => {
        setOpen((o) => !o);
      }}
      onLine={() => {
        setOpen(false);
      }}
    />
  );
}

/**
 * What WorkerPin draws: the title line (a plain line in the flow, a button once pinned) and,
 * opened, the card's lines under it.
 */
export function PinnedLine({
  ref,
  toggleRef,
  row,
  pinned,
  open,
  listId,
  onToggle,
  onLine,
}: {
  ref?: Ref<HTMLDivElement>;
  toggleRef?: Ref<HTMLButtonElement>;
  row: WorkersRow;
  pinned: boolean;
  open: boolean;
  listId: string;
  onToggle: () => void;
  onLine: () => void;
}) {
  return (
    <div ref={ref} className="wcard wpin" data-testid="thread-workers-pin" data-pinned={pinned || undefined} data-open={open || undefined}>
      {pinned ? (
        <button
          ref={toggleRef}
          type="button"
          className="wh text-caption"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={`${open ? "Hide" : "Show"} the threads: ${cardTitle(row)}`}
          onClick={onToggle}
        >
          <CardHead row={row} open={open} />
        </button>
      ) : (
        <div className="wh text-caption">
          <CardHead row={row} />
        </div>
      )}
      {open && (
        <div className="wpin-lines" id={listId} data-testid="thread-workers-pin-lines">
          {row.lines.map((l) => (
            <WorkerLineRow key={l.id} line={l} live onOpen={onLine} />
          ))}
        </div>
      )}
    </div>
  );
}
