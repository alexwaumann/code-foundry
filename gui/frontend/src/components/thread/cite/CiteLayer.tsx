import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { ArrowDown, ArrowUp, CornerDownLeft, MessageSquarePlus, Quote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { CITE_EDGE, CITE_GAP, citableItem, pinCite, placeCite, quoteAt, type CitePin, type CitePlacement, type CiteSide } from "@/lib/citation";
import { threadDraftKey, type EmberFocusTarget } from "@/lib/threadDraft";
import { findCitation } from "@/stores/compose";
import { endEdit, getEditing, getOpenComment, getTimeline, openComment, setCommentText, takeFlash, useCiteStore, useCommentText, useEditing, useOpenComment, type OpenComment } from "@/stores/cite";
import { cancelComment, saveComment } from "@/stores/citeComment";
import { CITE_ITEM_ATTR, citeItemSelector, clampToRoot, quoteItemSelector, highlightsSupported, lineRects, offsetOf, paint, plainText, rangeOf } from "./citeDom";
import { dockTop, frame, paneBox, quoteEdge, restBottom, restTop, revealQuote } from "./reveal";
import { CitationPreview } from "@/components/compose/CitationPreview";
import { instantCitation, revealRegion, useRegionCitations } from "./regions";
import "./cite.css";

export interface CiteOpen extends OpenComment {
  /** button: the Cite button under a selection; comment: the comment popover. */
  mode: "button" | "comment";
}

/** The item id of the citable answer a node is in, inside this thread's timeline; null outside every answer. */
function itemOf(node: Node | null, timeline: Element): string | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  const item = el?.closest(`[${CITE_ITEM_ATTR}]`);
  return item && timeline.contains(item) ? item.getAttribute(CITE_ITEM_ATTR) : null;
}

/**
 * A Go to source in progress: live until the next one or the unmount; the timer (or a held
 * mark's next click or key) ends its flash. Its mark is painted under the layer's flash
 * owner, apart from the popover's, so neither clears the other's.
 */
interface FlashRun {
  live: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Removes a held mark's listeners. */
  unlisten?: () => void;
}

const sameRange = (a: Range, b: Range) => a.startContainer === b.startContainer && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset;

/** Ends a Go to source run, its mark with it (a later run paints its own once its quote is found). */
function cancelFlash(run: FlashRun | null, owner: string): void {
  if (!run) return;
  run.live = false;
  clearTimeout(run.timer);
  run.unlisten?.();
  paint("cf-cite-mark", owner, null);
}

const HIDDEN: CitePlacement = { left: -10_000, top: -10_000, side: "below", visible: false, room: 0 };

/** Whether the thread body is on screen to hang a popover over: laid out, no page lightbox over it. */
function bodyShown(pane: HTMLElement, box: DOMRect): boolean {
  return box.width > 0 && box.height > 0 && pane.querySelector('[data-testid="thread-html-lightbox"]') === null;
}

/** Where the comment popover is, kept between frames (the pinned-line click reads it). */
interface CommentPlace {
  left: number | null;
  /** Its top at the quote (placeCite), or the edge the quote is past; null before the first. */
  natural: number | CitePin | null;
  minTop: number;
  maxBottom: number;
}

/**
 * Cite text from Claude's answers into the composer (docs/notes/citations.md). A mouseup
 * that leaves a selection inside one answer (lib/citation citableItem) shows a Cite
 * button under the selection's last line, centred where the pointer let go; any other
 * click or selection takes the button away. Cite turns it into the comment popover in
 * place, and a composer chip's click (stores/citeComment editChip) scrolls to its quote,
 * paints it amber and opens the same popover to edit the comment; a sent chip's Go to
 * source (requestFlash) scrolls there and flashes it.
 *
 * The comment popover is the thread's (stores/cite comments, by draft key), not this
 * layer's: it closes only on Save, Cancel or Escape in it (a click or focus anywhere else
 * leaves it open with its text), and a layer mounting again (the tab shown again, the
 * thread in another pane) shows it again. Placement (lib/citation placeCite) is recomputed
 * every frame while shown, so it follows the timeline's scroll and a row that remounts; the
 * Cite button hides while its line is out of view, the comment popover rests at the body's
 * top or above the composer instead (pinCite) with a line that brings the quote back. One
 * per thread body; `paneRef` is the body under the header (the edges, the timeline and the
 * composer dock).
 */
export function CiteLayer({ threadId, paneRef, emberFocus }: { threadId: string; paneRef: RefObject<HTMLElement | null>; emberFocus?: EmberFocusTarget | undefined }) {
  const draftKey = threadDraftKey(threadId, emberFocus);
  useRegionCitations(paneRef, threadId, draftKey);
  // This layer's paint owners (citeDom paint): the popover's span, and Go to source's flash.
  // Another pane's layer paints the same names under its own.
  const layerId = useId();
  const owner = `cite${layerId}`;
  const flashOwner = `${owner}:flash`;
  const [button, setButton] = useState<CiteOpen | null>(null);
  const stored = useOpenComment(draftKey);
  const comment = useMemo<CiteOpen | null>(() => stored && { ...stored, mode: "comment" }, [stored]);
  const open = comment ?? button;
  const [visible, setVisible] = useState(false);
  const [pin, setPin] = useState<CitePin | null>(null);
  const buttonRef = useRef(button);
  useLayoutEffect(() => {
    buttonRef.current = button;
  });
  const buttonSurface = useRef<HTMLDivElement>(null);
  const commentSurface = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const placement = useRef<CitePlacement>(HIDDEN);
  const side = useRef<CiteSide | null>(null);
  const place = useRef<CommentPlace>({ left: null, natural: null, minTop: 0, maxBottom: 0 });
  const virtualRef = useRef({ getBoundingClientRect: () => DOMRect.fromRect({ x: placement.current.left, y: placement.current.top, width: 0, height: 0 }) });

  const closeButton = () => {
    buttonRef.current = null;
    setButton(null);
    setVisible(false);
    placement.current = HIDDEN;
  };

  // A mouseup that leaves a selection in one answer: the Cite button. Anything else
  // (a collapsed selection, one that leaves its answer) takes the button away. Not while
  // the thread's comment popover is open: one at a time, and selecting (to copy) is free.
  useEffect(() => {
    const evaluate = (x: number) => {
      if (getOpenComment(draftKey)) return;
      const pane = paneRef.current;
      const timeline = pane?.querySelector('[data-testid="thread-timeline"]');
      const sel = window.getSelection();
      let id: string | null = null;
      let root: Element | null = null;
      let r: Range | null = null;
      if (sel && pane && timeline && !sel.isCollapsed && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const ends = [itemOf(sel.anchorNode, timeline), itemOf(sel.focusNode, timeline)];
        id = citableItem(ends[0] ?? null, ends[1] ?? null, sel.toString());
        root = id ? pane.querySelector(citeItemSelector(id)) : null;
        r = range;
        // One end past the answer (a triple-click ends at the next row's start) with no
        // text selected there: the part in the answer.
        for (const end of ends) {
          if (id || !end) continue;
          const el = pane.querySelector(citeItemSelector(end));
          const inside = el && clampToRoot(range, el);
          if (inside?.toString().trim()) {
            id = end;
            root = el;
            r = inside;
          }
        }
      }
      if (!sel || !pane || !id || !root || !r) {
        if (buttonRef.current) closeButton();
        return;
      }
      const pt = plainText(root);
      const q = quoteAt(pt.text, offsetOf(pt, r.startContainer, r.startOffset), offsetOf(pt, r.endContainer, r.endOffset));
      if (!q) {
        if (buttonRef.current) closeButton();
        return;
      }
      setButton({ mode: "button", anchor: { itemId: id, start: q.start, end: q.end, x: x - pane.getBoundingClientRect().left }, body: { threadId, itemId: id, comment: "", ...q }, editId: null, tint: "cf-cite-held" });
    };
    let pending: ReturnType<typeof setTimeout> | undefined;
    const onUp = (e: MouseEvent) => {
      const inside = e.target instanceof Node && (buttonSurface.current?.contains(e.target) || commentSurface.current?.contains(e.target));
      if (e.button !== 0 || inside) return;
      // After the browser has settled the selection (a click inside one collapses it after mouseup).
      clearTimeout(pending);
      pending = setTimeout(() => {
        evaluate(e.clientX);
      }, 0);
    };
    const onSelection = () => {
      if (buttonRef.current && window.getSelection()?.isCollapsed !== false) closeButton();
    };
    document.addEventListener("mouseup", onUp);
    document.addEventListener("selectionchange", onSelection);
    return () => {
      clearTimeout(pending);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("selectionchange", onSelection);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- closeButton sets this layer's state and refs only.
  }, [threadId, draftKey, paneRef]);

  // A composer chip asks to edit its comment: go to the quote, then open the popover there
  // (above the chip when the quote is not in this thread any more). Already open (this
  // layer mounted again with it): nothing to do.
  const editing = useEditing(draftKey);
  useEffect(() => {
    if (!editing || getOpenComment(draftKey)?.editId === editing) return;
    const c = findCitation(draftKey, editing);
    const pane = paneRef.current;
    if (!c || !pane) {
      endEdit(draftKey);
      return;
    }
    if (c.region) {
      openComment(draftKey, { anchor: null, body: c, editId: c.id, tint: "cf-cite-mark" }, c.comment);
      return;
    }
    let live = true;
    void revealQuote(threadId, pane, c).then((at) => {
      if (!live || getEditing(draftKey) !== editing) return;
      openComment(draftKey, { anchor: at && { itemId: c.itemId, start: at.start, end: at.end, x: "end" }, body: c, editId: c.id, tint: "cf-cite-mark" }, c.comment);
    });
    return () => {
      live = false;
    };
  }, [editing, draftKey, threadId, paneRef]);

  // A sent chip's Go to source: scroll to the quote and flash it. The layer takes the
  // request (the store forgets it), so a layer mounting later (back to this thread) does
  // not replay it; the run is cancelled by the next request or the unmount, not by that.
  const flash = useCiteStore((s) => (s.flash?.threadId === threadId ? s.flash : null));
  const flashRun = useRef<FlashRun | null>(null);
  useEffect(() => {
    const pane = paneRef.current;
    if (!flash || !pane) return;
    takeFlash(flash.seq);
    cancelFlash(flashRun.current, flashOwner);
    const run: FlashRun = { live: true, timer: undefined };
    flashRun.current = run;
    const alive = () => run.live;
    if (flash.cite.region) {
      void revealRegion(threadId, pane, flash.cite, alive).then(stop => {
        if (!stop) return;
        if (!alive()) { stop(); return; }
        run.unlisten = stop;
        run.timer = setTimeout(stop, 1600);
      });
      return;
    }
    void revealQuote(threadId, pane, flash.cite).then(async (at) => {
      if (!alive() || !at) return;
      await frame();
      const root = pane.querySelector(quoteItemSelector(flash.cite.itemId));
      if (!root || !alive()) return;
      const pt = plainText(root);
      paint("cf-cite-mark", flashOwner, rangeOf(pt, at.start, at.end), lineRects(pt, at.start, at.end));
      const unmark = () => {
        paint("cf-cite-mark", flashOwner, null);
      };
      if (flash.hold) {
        // Held (an agent search's hit): until the user clicks or types.
        const end = () => {
          run.unlisten?.();
          unmark();
        };
        window.addEventListener("pointerdown", end, true);
        window.addEventListener("keydown", end, true);
        run.unlisten = () => {
          window.removeEventListener("pointerdown", end, true);
          window.removeEventListener("keydown", end, true);
          run.unlisten = undefined;
        };
        return;
      }
      run.timer = setTimeout(unmark, 1600);
    });
  }, [flash, threadId, paneRef, flashOwner]);

  // While shown: place it every frame (it follows the scroll and the field's growth). The
  // Cite button hides while its line is out of view; the comment popover keeps the span
  // painted and rests at an edge (pinCite) while its quote is past it or under it.
  useEffect(() => {
    if (!open) return;
    side.current = null;
    place.current = { left: null, natural: null, minTop: 0, maxBottom: 0 };
    let raf = 0;
    let painted: Range | null = null;
    let shown = false;
    let pinned: CitePin | null = null;
    // Whether a pinned line coming or going may be drawn at once (flushSync): not from the effect itself.
    let sync = true;
    const show = (v: boolean) => {
      if (v === shown) return;
      shown = v;
      setVisible(v);
    };
    // The comment popover's top-left, the pinned line's state with it, and its field's room.
    const putComment = (el: HTMLElement, left: number, top: number, room: number) => {
      el.style.left = `${String(left)}px`;
      el.style.top = `${String(top)}px`;
      const field = fieldRef.current;
      if (field) {
        const chrome = el.getBoundingClientRect().height - field.getBoundingClientRect().height;
        field.style.maxHeight = `${String(Math.max(36, room - chrome))}px`;
      }
    };
    const tickButton = (pane: HTMLElement, content: HTMLElement) => {
      const anchor = open.anchor;
      if (!anchor) return;
      const box = paneBox(pane);
      const size = content.getBoundingClientRect();
      const root = pane.querySelector(citeItemSelector(anchor.itemId));
      const rects = root ? lineRects(plainText(root), anchor.start, anchor.end) : [];
      const first = rects[0];
      const last = rects[rects.length - 1];
      if (!first || !last) {
        show(false);
        return;
      }
      const x = anchor.x === "end" ? last.right : box.left + anchor.x;
      const p = placeCite({ first, last, x, width: size.width, height: size.height, pane: box, floor: dockTop(pane) });
      placement.current = p;
      show(p.visible);
    };
    const tickComment = (pane: HTMLElement, el: HTMLElement) => {
      const box = paneBox(pane);
      if (!bodyShown(pane, box)) {
        show(false);
        return;
      }
      const size = el.getBoundingClientRect();
      const anchor = open.anchor;
      const at = place.current;
      at.maxBottom = restBottom(pane);
      if (anchor) {
        const root = pane.querySelector(citeItemSelector(anchor.itemId));
        const pt = root ? plainText(root) : null;
        const rects = pt ? lineRects(pt, anchor.start, anchor.end) : [];
        const first = rects[0];
        const last = rects[rects.length - 1];
        if (pt && first && last) {
          const x = anchor.x === "end" ? last.right : box.left + anchor.x;
          const p = placeCite({ first, last, x, width: size.width, height: size.height, pane: box, floor: dockTop(pane), side: side.current ?? undefined });
          side.current ??= p.side;
          at.left = p.left;
          at.natural = p.top;
          // Repainted when the span's text nodes change (the row remounted, the markdown
          // re-rendered while streaming): a range over replaced nodes paints nothing.
          const r = rangeOf(pt, anchor.start, anchor.end);
          if (!highlightsSupported() || !r || !painted || !sameRange(painted, r)) {
            painted = r;
            paint(open.tint, owner, r, rects);
          }
        } else {
          // The row is not mounted (far off screen) or does not draw the span: the edge it is
          // past, from its place in the list; else the last one known.
          const edge = quoteEdge(threadId, anchor.itemId);
          if (edge) at.natural = edge;
          else if (typeof at.natural === "number") at.natural = at.natural < (at.minTop + at.maxBottom) / 2 ? "top" : "bottom";
          else at.natural ??= "bottom";
          if (at.left === null) {
            const want = anchor.x === "end" ? box.left + box.width / 2 : box.left + anchor.x;
            at.left = Math.max(box.left + CITE_EDGE, Math.min(want - size.width / 2, box.right - CITE_EDGE - size.width));
          }
        }
      } else if (open.editId) {
        // Above the composer chip being edited (its quote is not in the thread): no pinning.
        const chip = pane.querySelector(`[data-cite="${CSS.escape(open.editId)}"]`)?.getBoundingClientRect();
        if (chip) {
          const left = Math.max(box.left + CITE_EDGE, Math.min(chip.left + chip.width / 2 - size.width / 2, box.right - CITE_EDGE - size.width));
          const top = chip.top - CITE_GAP - size.height;
          putComment(el, left, top, chip.top - CITE_GAP - box.top - CITE_EDGE);
          show(true);
        }
        return;
      }
      if (at.left === null || at.natural === null) return;
      at.minTop = restTop(pane, at.left, size.width);
      let p = pinCite({ natural: at.natural, height: size.height, minTop: at.minTop, maxBottom: at.maxBottom });
      if (p.pin !== pinned) {
        // The pinned line comes or goes: drawn now, so this frame places the new height.
        pinned = p.pin;
        const next = p.pin;
        if (sync) {
          flushSync(() => {
            setPin(next);
          });
        } else setPin(next);
        const height = el.getBoundingClientRect().height;
        const top = p.pin === "top" ? at.minTop : p.pin === "bottom" ? Math.max(at.minTop, at.maxBottom - height) : p.top;
        p = { ...p, top };
      }
      putComment(el, at.left, p.top, p.room);
      show(true);
    };
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const pane = paneRef.current;
      if (!pane) return;
      if (open.mode === "button") {
        if (buttonSurface.current) tickButton(pane, buttonSurface.current);
      } else if (commentSurface.current) {
        tickComment(pane, commentSurface.current);
      }
    };
    // The first placement now, so the field can take the keyboard at once (keys typed right
    // after Cite are not lost); from this effect the pinned line cannot be drawn synchronously.
    sync = false;
    tick();
    sync = true;
    return () => {
      cancelAnimationFrame(raf);
      setVisible(false);
      setPin(null);
      // What this open painted goes with it: the next one (another chip, its quote not in
      // the thread) paints its own on its first tick, or nothing.
      paint(open.tint, owner, null);
    };
  }, [open, paneRef, owner, threadId]);

  // Escape in the comment popover cancels it (Escape anywhere else is not its: the composer's
  // stays the composer's). Captured on the window, ahead of every Radix dismiss layer on the
  // document: the composer chip's tooltip, shut by the click that opened this popover, is
  // such a layer until its fade-out ends, and would take Escape first and mark it handled,
  // leaving the popover open (as ThreadInfoOverlay's Escape).
  const commentOpen = comment !== null;
  useEffect(() => {
    if (!commentOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      if (!(e.target instanceof Node) || !commentSurface.current?.contains(e.target)) return;
      e.preventDefault();
      cancelComment(draftKey);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
    };
  }, [commentOpen, draftKey]);

  // Unmounted (another tab, another thread, the thread gone): nothing stays painted or
  // marked. The thread's open comment stays (shown again with the thread); a chip edit still
  // finding its quote ends.
  useEffect(
    () => () => {
      cancelFlash(flashRun.current, flashOwner);
      paint("cf-cite-held", owner, null);
      paint("cf-cite-mark", owner, null);
      const asked = getEditing(draftKey);
      if (asked !== undefined && getOpenComment(draftKey)?.editId !== asked) endEdit(draftKey);
    },
    [draftKey, owner, flashOwner],
  );

  const toComment = () => {
    if (!button) return;
    closeButton();
    openComment(draftKey, { anchor: button.anchor, body: button.body, editId: null, tint: "cf-cite-held" }, "");
  };

  // The pinned line: bring the quote back into view (and clear of the popover), the keyboard back in the field.
  const bringBack = async () => {
    const pane = paneRef.current;
    const anchor = comment?.anchor;
    if (!pane || !comment || !anchor) return;
    const at = await revealQuote(threadId, pane, { ...comment.body, start: anchor.start, end: anchor.end });
    if (at) {
      await frame();
      const tl = getTimeline(threadId);
      const p = place.current;
      const height = commentSurface.current?.getBoundingClientRect().height ?? 0;
      // In view but under the popover resting at an edge: scroll it clear.
      if (tl && typeof p.natural === "number") {
        const by = p.natural < p.minTop ? p.natural - p.minTop - CITE_EDGE : p.natural + height > p.maxBottom ? p.natural + height - p.maxBottom + CITE_EDGE : 0;
        if (by !== 0) {
          tl.unpin();
          tl.scroller.scrollTop += by;
        }
      }
    }
    fieldRef.current?.focus();
  };

  return (
    <>
      <Popover
        open={button !== null}
        onOpenChange={(o) => {
          if (!o) closeButton();
        }}
      >
        <PopoverAnchor virtualRef={virtualRef} />
        {button && (
          <PopoverContent
            ref={buttonSurface}
            side="bottom"
            align="start"
            sideOffset={0}
            avoidCollisions={false}
            updatePositionStrategy="always"
            data-testid="cite-button-surface"
            data-mode="button"
            data-hidden={visible ? undefined : ""}
            className="flex w-auto items-center rounded-md border-[color-mix(in_oklab,var(--cf-text)_12%,var(--cf-border))] p-0 data-[hidden]:invisible"
            onOpenAutoFocus={(e) => {
              e.preventDefault();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
            }}
          >
            <button
              type="button"
              data-testid="cite-button"
              className="flex h-7 items-center gap-1.5 pr-2.5 pl-2 text-body-sm font-medium outline-none hover:bg-[color-mix(in_oklab,var(--cf-text)_6%,var(--cf-surface-overlay))] focus-visible:bg-[color-mix(in_oklab,var(--cf-text)_6%,var(--cf-surface-overlay))]"
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => {
                closeButton();
                instantCitation(draftKey, button.body);
              }}
            >
              <Quote aria-hidden className="size-3 fill-current stroke-0 text-cf-warning-text" />
              Cite
            </button>
            <Tip label="Cite with a note">
              <button type="button" aria-label="Cite with a note" data-testid="cite-with-note"
                className="flex size-7 items-center justify-center border-l border-cf-border text-cf-text-muted hover:bg-cf-control-hover"
                onMouseDown={e => { e.preventDefault(); }} onClick={toComment}>
                <MessageSquarePlus className="size-3.5" />
              </button>
            </Tip>
          </PopoverContent>
        )}
      </Popover>
      {comment &&
        createPortal(
          // Not a Radix popover: nothing outside it dismisses it, it traps no focus and blocks no
          // pointer. Under menus, dialogs and the palette (z-50), which open over it.
          <div
            ref={commentSurface}
            role="dialog"
            aria-label={comment.editId ? "Edit the comment on a quote" : "Comment on a quote"}
            data-testid="cite-popover"
            data-mode="comment"
            data-editing={comment.editId ? "" : undefined}
            data-hidden={visible ? undefined : ""}
            data-pinned={pin ?? undefined}
            className="fixed z-40 w-80 overflow-hidden rounded-lg border bg-cf-surface-overlay p-2 text-cf-text shadow-lg outline-hidden data-[hidden]:invisible"
          >
            {pin && <PinnedQuote text={comment.body.text} pin={pin} onReveal={() => void bringBack()} />}
            {comment.body.region && <CitationPreview region={comment.body.region} size="large" />}
            <StoredCommentForm draftKey={draftKey} open={comment} shown={visible} fieldRef={fieldRef} />
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * The line over the comment field while the popover rests at an edge: the quote on one line
 * and an arrow toward it; a click brings the quote back. A press keeps the keyboard in the field.
 */
export function PinnedQuote({ text, pin, onReveal }: { text: string; pin: CitePin; onReveal: () => void }) {
  const quote = text.replace(/\s+/g, " ").trim();
  const Arrow = pin === "top" ? ArrowUp : ArrowDown;
  return (
    <Tip label={quote} whenTruncated>
      <button
        type="button"
        data-testid="cite-pinned-quote"
        aria-label={`Scroll to the quote: ${quote}`}
        className="mb-1.5 flex h-6 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-body-sm text-cf-text-muted outline-none hover:bg-[color-mix(in_oklab,var(--cf-text)_6%,var(--cf-surface-overlay))] hover:text-cf-text focus-visible:bg-[color-mix(in_oklab,var(--cf-text)_6%,var(--cf-surface-overlay))]"
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={onReveal}
      >
        <Quote aria-hidden className="size-3 shrink-0 fill-current stroke-0 text-cf-warning-text" />
        <span className="min-w-0 flex-1 truncate text-left">{quote}</span>
        <Arrow aria-hidden className="size-3.5 shrink-0" data-testid="cite-pinned-arrow" data-dir={pin === "top" ? "up" : "down"} />
      </button>
    </Tip>
  );
}

/** The comment form over the thread's stored comment: its text lives in stores/cite, so it outlives the layer. */
function StoredCommentForm({ draftKey, open, shown, fieldRef }: { draftKey: string; open: CiteOpen; shown: boolean; fieldRef: RefObject<HTMLTextAreaElement | null> }) {
  const text = useCommentText(draftKey);
  return (
    <CommentForm
      open={open}
      shown={shown}
      comment={text}
      setComment={(t) => {
        setCommentText(draftKey, t);
      }}
      fieldRef={fieldRef}
      onSave={() => {
        saveComment(draftKey);
      }}
      onCancel={() => {
        cancelComment(draftKey);
      }}
    />
  );
}

/** The comment popover's body: a growing multi-line field, then Cancel and Save at the bottom right. */
export function CommentForm({
  open,
  shown,
  comment,
  setComment,
  fieldRef,
  onSave,
  onCancel,
}: {
  open: CiteOpen;
  /** Placed and visible: only then can the field take the keyboard (a hidden one cannot). */
  shown: boolean;
  comment: string;
  setComment: (s: string) => void;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  onSave: () => void;
  onCancel: () => void;
}) {
  // The field fits its text (WebKit has no field-sizing), within its max height (the frame loop sets it).
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${String(field.scrollHeight + 2)}px`;
  }, [comment, fieldRef]);
  // Focus once shown (the button turned into the form, or an edit opened it: hidden until its first placement).
  useEffect(() => {
    const field = fieldRef.current;
    if (!field || !shown) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [fieldRef, shown, open.editId, open.body]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <Textarea
        ref={fieldRef}
        rows={1}
        value={comment}
        aria-label={open.editId ? "Edit the comment on this quote" : "Comment on this quote"}
        placeholder="Add a comment (optional)"
        data-testid="cite-comment"
        className="min-h-0 resize-none overflow-y-auto px-2.5 py-1.5 text-body-sm"
        onChange={(e) => {
          setComment(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSave();
          }
        }}
      />
      <div className="mt-2 flex justify-end gap-1.5">
        <Button type="button" variant="outline" size="xs" data-testid="cite-cancel" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="xs" data-testid="cite-save">
          Save
          <CornerDownLeft aria-hidden className="opacity-70" />
        </Button>
      </div>
    </form>
  );
}
