import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { afterRev, runLayoutCommand } from "@/shell/commands";
import { useFullscreenPane } from "@/shell/fullscreen";
import { shellFrame } from "@/shell/geometry/rails";
import { panesOf, type Frame, type GeoNode } from "@/shell/geometry/types";
import { dragSizes, evenSizes, gutterCursor, gutterReach, sizesArg, startDrag, withSizes, type GutterDrag } from "@/shell/resize";
import { useBackgroundPanes } from "@/shell/pageCache";
import { useSettingValue } from "@/stores/settings";
import { reportViewport } from "@/shell/viewport";
import { geoTree, inOrder, useCurrentSpaceId, useLayoutStore, useTree, type LayoutState } from "@/stores/layout";
import { setShellFrame } from "@/stores/shellView";
import { EmptySpace } from "./EmptySpace";
import { Gutter } from "./Gutter";
import { PaneView } from "./PaneView";

/**
 * What the drawn frame depends on beyond the tree's shape, in one string: each pane's tabs (kind
 * and thread: the minimums go by the active tab's kind, the fold order by whether a pane holds a
 * thread's tab and which thread the focused tab belongs to), its active tab, and whether the user
 * collapsed it. The grid lays out
 * again only when it changes, not when a tab is renamed.
 */
function tabsKey(s: LayoutState, spaceId: string): string {
  return Object.values(s.panes)
    .filter((p) => p.spaceId === spaceId)
    .map((p) => `${p.id}${p.collapsed ? "!" : ""}=${p.active}|${p.tabIds.map((id) => `${id}:${s.tabs[id]?.kind ?? ""}:${s.tabs[id]?.thread ?? ""}`).join(",")}`)
    .sort()
    .join("\n");
}

/** The frame of full screen: the one pane over the whole area, no gutter. */
function fullscreenFrame(pane: string, w: number, h: number): Frame {
  return { w, h, rects: { [pane]: { x: 0, y: 0, w, h, rail: false } }, gutters: [] };
}

/**
 * The current space's panes, tiling the content area (docs/notes/shell-model.md, "Structure"):
 * the layout's tree laid out with pane minimums (shell/geometry), each pane absolutely placed at
 * its rectangle, 12px gutters between them that resize by drag. The area's size goes to the
 * daemon (SetViewport) for placement. A space with no pane shows the composer (EmptySpace).
 * When the area cannot keep every pane at its minimum, panes fold to rails (shell/geometry/rails:
 * derived per frame, the stored layout unchanged). In full screen only the focused pane is drawn,
 * over the whole area. Approved background documents can stay mounted. See docs/notes/shell-19-rails-fullscreen.md.
 */
export function PaneGrid() {
  const spaceId = useCurrentSpaceId();
  const tree = useTree(spaceId);
  const tabs = useLayoutStore((s) => tabsKey(s, spaceId));
  const focus = useLayoutStore((s) => s.spaces[spaceId]?.focus ?? "");
  const mru = useLayoutStore((s) => s.spaces[spaceId]?.mru);
  const full = useFullscreenPane();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // The gutter being dragged, and the sizes last committed until the layout holds them.
  const [drag, setDrag] = useState<{ d: GutterDrag; sizes: number[]; delta: number } | null>(null);
  const [sent, setSent] = useState<{ split: string; sizes: number[] } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      reportViewport(r.width, r.height);
      setSize((prev) => (prev && prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // The tree with its tabs (minimums and fold order), and on top the sizes on their way to the daemon, then the gutter being dragged's.
  const stored = useMemo<GeoNode | null>(
    () => (tree ? geoTree(useLayoutStore.getState(), spaceId) : null),
    // `tabs` stands for what the tree reads from the panes and tabs.
    // oxlint-disable-next-line react/exhaustive-deps
    [tree, tabs, spaceId],
  );
  const shown = useMemo(() => {
    const committed = sent ? withSizes(stored, sent.split, sent.sizes) : stored;
    return drag ? withSizes(committed, drag.d.split, drag.sizes) : committed;
  }, [stored, sent, drag]);
  const frame = useMemo<Frame | null>(() => {
    if (!size || !shown) return null;
    if (full) return fullscreenFrame(full, size.w, size.h);
    return shellFrame({ root: shown, w: size.w, h: size.h, focus, mru });
  }, [shown, size, full, focus, mru]);
  useEffect(() => {
    setShellFrame(frame);
  }, [frame]);
  useEffect(
    () => () => {
      setShellFrame(null);
    },
    [],
  );

  /**
   * pane.resize with these sizes, after the resizes already on their way (the last one made wins);
   * they stay drawn until the daemon's commit arrives (or newer ones replace them), so the panes do
   * not jump back.
   */
  const commit = (d: GutterDrag, sizes: number[]) => {
    const next = { split: d.split, sizes };
    setSent(next);
    void inOrder(() => runLayoutCommand("pane.resize", { split: next.split, sizes: sizesArg(next.sizes) }))
      .then((res) => (res ? afterRev(res.revision) : undefined))
      .finally(() => {
        setSent((cur) => (cur === next ? null : cur));
      });
  };

  const background = useBackgroundPanes(useSettingValue("plugins.background_tabs"), useSettingValue("plugins.paused_background"));
  const panes = useMemo(() => (full ? [full] : panesOf(shown).map((p) => p.id)), [shown, full]);
  // Each gutter's cursor (docs/notes/shell-model.md, "Dividers"): which ways it can still move, from
  // what is drawn; the one being dragged from where the drag took it.
  const cursors = useMemo(() => {
    const out = new Map<string, string>();
    if (!frame) return out;
    for (const g of frame.gutters) {
      const key = `${g.split}/${String(g.i)}`;
      if (g.fixed) {
        out.set(key, gutterCursor(g.row, null));
        continue;
      }
      const dragging = drag && drag.d.split === g.split && drag.d.i === g.i ? drag : null;
      const d = dragging ? dragging.d : startDrag(shown, frame, g.split, g.i);
      out.set(key, gutterCursor(g.row, d ? gutterReach(d, dragging?.delta ?? 0) : null));
    }
    return out;
  }, [frame, shown, drag]);
  const dragCursor = drag ? cursors.get(`${drag.d.split}/${String(drag.d.i)}`) : undefined;
  return (
    <div ref={ref} className="relative min-h-0 min-w-0 flex-1" data-testid="shell-grid" data-space-id={spaceId}>
      {tree === null && <EmptySpace />}
      {[...new Set([...panes, ...background])].map(id => {
        const rect = frame?.rects[id];
        return rect || background.includes(id) ? <PaneView key={id} paneId={id} rect={rect} focused={!!rect && id === focus} /> : null;
      })}
      {frame &&
        frame.gutters.map((g) => (
          <Gutter
            key={`${g.split}/${String(g.i)}`}
            gutter={g}
            cursor={cursors.get(`${g.split}/${String(g.i)}`) ?? "not-allowed"}
            onStart={() => {
              // From what is drawn, as a key's step (a resize whose commit is on its way included).
              const d = startDrag(shown, frame, g.split, g.i);
              // A gutter that cannot move either way does nothing (docs/notes/shell-model.md, "Dividers").
              if (!d || gutterCursor(g.row, gutterReach(d)) === "not-allowed") return false;
              setDrag({ d, sizes: [...d.sizes], delta: 0 });
              return true;
            }}
            onDrag={(delta) => {
              setDrag((cur) => (cur ? { d: cur.d, sizes: dragSizes(cur.d, delta), delta } : cur));
            }}
            onEnd={(moved) => {
              setDrag(null);
              if (moved && drag) commit(drag.d, drag.sizes);
            }}
            onStep={(delta) => {
              // From what is drawn (a step whose commit is on its way included), so quick presses add up.
              const d = startDrag(shown, frame, g.split, g.i);
              const reach = d ? gutterReach(d) : null;
              // A key the way it cannot go does nothing (no commit of the same sizes).
              if (d && reach && (delta < 0 ? reach.back : reach.forward)) commit(d, dragSizes(d, delta));
            }}
            onReset={() => {
              const d = startDrag(shown, frame, g.split, g.i);
              if (d) commit(d, evenSizes(d));
            }}
          />
        ))}
      {/* While a gutter is dragged, the cursor says which ways it can still go wherever the pointer is. */}
      {dragCursor && <div aria-hidden className="absolute inset-0 z-20" style={{ cursor: dragCursor }} data-page-input="block" data-testid="shell-gutter-drag" />}
    </div>
  );
}
