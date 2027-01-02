import { createElement, memo, useContext, useMemo, useRef } from "react";
import { ChevronRight } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { ChangeView } from "@/api/undoChanges";
import { Tip } from "@/components/ui/tooltip";
import { sentTime } from "@/lib/format";
import type { TimelineRow } from "@/lib/threadTimeline";
import { CHANGES_UNFOLDED, changeIcon, lineState, madeLabel, mergeChanges, type LineState } from "@/lib/undoLines";
import { setRowExpanded, useRowExpanded, useThreadStore } from "@/stores/thread";
import { undoLine, undoLines, useUndoLinesStore } from "@/stores/undoLines";
import { useUndosStore } from "@/stores/undos";
import { FoldInPlaceContext, useThreadCtx } from "./context";

/**
 * What the thread, or a plugin's page in its tab, changed on its own in a turn, under the turn's
 * reply (lib/threadTimeline): a quiet line per change, its icon, its label, what its undo does not
 * put back or which page made it, and on the right Undo, "Undone" or the time it was made, in the
 * one slot so that nothing moves (lib/undoLines). More than three fold into "Made N changes" with
 * Undo all. Only the user presses these: a thread takes back its own with undo.run.
 */
export const ChangesRow = memo(function ChangesRow({ row }: { row: Extract<TimelineRow, { type: "changes" }> }) {
  const { threadId } = useThreadCtx();
  const items = useThreadStore(
    useShallow((s) =>
      row.ids.map((id) => {
        const it = s.logs[threadId]?.byId[id];
        return it?.kind === "changes" ? it : undefined;
      }),
    ),
  );
  const { entries, dropped } = useMemo(() => mergeChanges(items), [items]);
  const list = useUndosStore((s) => s.list);
  const open = useRowExpanded(threadId, row.key, false);
  const foldInPlace = useContext(FoldInPlaceContext);
  const ref = useRef<HTMLDivElement>(null);
  const short = useUndoLinesStore((s) => s.short[row.key] ?? 0);
  const states = entries.map((e) => lineState(e, list));
  if (entries.length === 0) return null;
  const lines = entries.map((e, i) => <ChangeLine key={e.undoId} change={e} state={states[i] ?? { slot: "time" }} />);
  if (entries.length + dropped <= CHANGES_UNFOLDED) {
    return (
      <div ref={ref} className="acts" data-testid="thread-changes">
        {lines}
      </div>
    );
  }
  // Undo all takes what can still be taken back, oldest first here, newest first as it runs.
  const live = entries.filter((_, i) => states[i]?.slot === "undo").map((e) => e.undoId);
  const toggle = () => {
    const el = ref.current;
    const change = () => {
      setRowExpanded(threadId, row.key, !open);
    };
    if (el) foldInPlace(el, change);
    else change();
  };
  return (
    <div ref={ref} className="acts" data-testid="thread-changes" data-folded={!open || undefined}>
      <div className="pline text-caption" data-live="true">
        <button type="button" className="fold" aria-expanded={open} data-testid="thread-changes-fold" onClick={toggle}>
          <ChevronRight aria-hidden className={open ? "rotate-90" : undefined} />
          <span className="nm">{madeLabel(entries.length + dropped)}</span>
          {short > 0 && <span className="st" data-note="">{short === 1 ? "1 not taken back" : `${String(short)} not taken back`}</span>}
        </button>
        {live.length > 0 && (
          <UndoAll
            ids={live}
            onShort={() => {
              if (!open) toggle();
            }}
            rowKey={row.key}
          />
        )}
      </div>
      {open && lines}
      {open && dropped > 0 && (
        <div className="pline text-caption" data-live="true" data-testid="thread-changes-dropped">
          <span className="st">{dropped === 1 ? "1 older change not listed" : `${String(dropped)} older changes not listed`}</span>
        </div>
      )}
    </div>
  );
});

function UndoAll({ ids, rowKey, onShort }: { ids: readonly string[]; rowKey: string; onShort: () => void }) {
  const busy = useUndoLinesStore((s) => ids.some((id) => s.running[id]));
  return (
    <button
      type="button"
      className="ub"
      disabled={busy}
      data-testid="thread-changes-undo-all"
      onClick={() => {
        void undoLines(rowKey, ids).then((short) => {
          if (short > 0) onShort();
        });
      }}
    >
      Undo all
    </button>
  );
}

/** One change: what it says beside its label is what the last use left, else why it can no longer be taken back, else what its undo loses; and the page it came from. */
function ChangeLine({ change: e, state }: { change: ChangeView; state: LineState }) {
  const failed = useUndoLinesStore((s) => s.failed[e.undoId]);
  const running = useUndoLinesStore((s) => s.running[e.undoId] === true);
  const note = state.slot === "undone" ? "" : (failed ?? e.note);
  const why = state.slot === "time" ? (state.why ?? "") : "";
  const said = note || why || (state.slot === "undo" ? e.loses : "");
  const side = [said, e.page && `from the page ${e.page}`].filter(Boolean).join(" · ");
  return (
    <div className="pline text-caption" data-live="true" data-undone={state.slot === "undone" || undefined} data-testid="thread-change" data-undo-id={e.undoId} data-state={state.slot}>
      {createElement(changeIcon(e.command), { "aria-hidden": true })}
      {/* One tooltip for both: in a narrow pane the side text steps aside whole (thread.css) and shows here. */}
      <Tip label={side ? `${e.label}\n${side}` : e.label} whenTruncated>
        <span className="tx">
          <span className="nm">{e.label}</span>
          {side && (
            <span className="st" data-note={note ? "" : undefined} data-testid="thread-change-side">
              {side}
            </span>
          )}
        </span>
      </Tip>
      <Slot change={e} state={state} running={running} />
    </div>
  );
}

function Slot({ change: e, state, running }: { change: ChangeView; state: LineState; running: boolean }) {
  switch (state.slot) {
    case "undo":
      return (
        <button
          type="button"
          className="ub"
          aria-label={`Undo ${e.label}`}
          disabled={running}
          data-testid="thread-change-undo"
          onClick={() => {
            void undoLine(e.undoId);
          }}
        >
          Undo
        </button>
      );
    case "undone":
      return <span className="tm">Undone</span>;
    default:
      return <span className="tm">{sentTime(e.madeAtMs)}</span>;
  }
}
