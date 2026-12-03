import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { CLOSES_WITH_THREAD, closesWithThread, setClosesWithThread } from "@/shell/closesWithThread";
import { linkedRowOf, rowAction } from "@/shell/linked";
import { linkedRowFit } from "@/shell/linkedRowFit";
import { runLinked } from "@/shell/linkedRun";
import { shellSurfaceOf } from "@/shell/surfaces/registry";
import { useLeadThread, useNameProvisional, useThreadName } from "@/shell/useThreadName";
import { cn } from "@/lib/utils";
import { useLayoutStore, type TabEntry } from "@/stores/layout";
import { ThreadDot } from "./ThreadDot";

/**
 * The quiet row under a linked tab's strip (docs/notes/shell-model.md, "Linked surfaces"):
 * "Diff of ● thread", the whole row the link back to the thread (shell/linked.ts rowAction).
 * Live while the thread is open in this space; dormant otherwise, drawn quieter, and naming
 * the space when the thread lives in another. Then the surface's own slot (`linkedRowEnd`: a
 * linked terminal's Reset), and at the right end the tab's "Closes with thread" switch
 * (docs/notes/tab-closes-with-thread.md). Nothing for an unlinked tab or a thread's own. A child
 * thread's tab names its lead, the thread the user can find in the sidebar
 * (docs/notes/linked-names-lead.md): its name, status, place and link are the lead's.
 *
 * As the pane narrows the name is cut first, then the switch drops its words (shell/linkedRowFit.ts),
 * measured on an invisible copy of the row at its natural width.
 */
export function LinkedRow({ tab }: { tab: TabEntry }) {
  const lead = useLeadThread(tab.thread);
  const row = useLayoutStore(useShallow((s) => linkedRowOf(s, tab, lead)));
  const surface = shellSurfaceOf(tab.kind);
  const name = useThreadName(lead);
  // Muted and italic while the lead's name is not final, as its sidebar row and tab.
  const provisional = useNameProvisional(lead);
  const spaceName = useLayoutStore((s) => (row?.elsewhere ? (s.spaces[row.elsewhere]?.name ?? row.elsewhere) : ""));
  const rowRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const [words, setWords] = useState(true);
  const shown = row !== null;
  useLayoutEffect(() => {
    const el = rowRef.current;
    const probe = probeRef.current;
    if (!el || !probe) return;
    const measure = () => {
      const part = (id: string, root: ParentNode = probe) => root.querySelector<HTMLElement>(`[data-fit="${id}"]`)?.getBoundingClientRect().width ?? 0;
      const end = part("end", el);
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      const nameW = part("name");
      const wordsW = part("words");
      // The probe is the row at its natural width without the end slot (read from the row itself).
      const fixed = probe.getBoundingClientRect().width - nameW - wordsW + (end > 0 ? end + gap : 0);
      setWords(linkedRowFit({ avail: el.getBoundingClientRect().width, fixed, name: nameW, words: wordsW }).words);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(probe);
    const end = el.querySelector('[data-fit="end"]');
    if (end) ro.observe(end);
    return () => {
      ro.disconnect();
    };
  }, [shown]);
  if (!row) return null;
  const end = surface.linkedRowEnd?.(tab);
  const on = closesWithThread(tab);
  const noun = <span className="shrink-0 text-cf-text-muted">{surface.linkedNoun ?? tab.kind} of </span>;
  const space = row.elsewhere ? <span className="shrink-0 text-cf-text-muted">· in {spaceName}</span> : null;
  const nameClass = cn("min-w-0 truncate", row.live ? "font-medium" : "", provisional && "text-cf-text-muted italic");
  return (
    <div
      ref={rowRef}
      className={cn("relative flex h-8 shrink-0 items-center gap-2 overflow-hidden border-b border-cf-divider px-2 text-body-sm", row.live ? "text-cf-text" : "text-cf-text-muted")}
      data-testid="shell-linked-row"
      data-live={row.live || undefined}
      data-thread-id={row.thread}
      data-words={words || undefined}
    >
      <button
        type="button"
        className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left outline-none hover:bg-cf-control-hover/50 focus-visible:ring-1 focus-visible:ring-cf-focus"
        data-testid="shell-linked-row-link"
        onClick={() => {
          void runLinked(rowAction(row, tab.paneId));
        }}
      >
        {noun}
        <ThreadDot threadId={row.thread} className={cn(!row.live && "opacity-60")} />
        <Tip label={name} whenTruncated side="bottom">
          <span className={nameClass} data-testid="shell-linked-row-name" data-provisional={provisional || undefined}>
            {name}
          </span>
        </Tip>
        {space && <span data-testid="shell-linked-row-space" className="flex shrink-0">{space}</span>}
      </button>
      {end != null && (
        <span className="flex shrink-0 items-center empty:hidden" data-testid="shell-linked-row-end" data-fit="end">
          {end}
        </span>
      )}
      <ClosesToggle tabId={tab.id} on={on} words={words} />
      {/* The row at its natural width, the name uncut and the words shown: what the fit measures. */}
      <div ref={probeRef} aria-hidden inert className="invisible absolute top-0 left-0 flex h-8 w-max items-center gap-2 px-2" data-testid="shell-linked-row-probe">
        <span className="flex items-center gap-1.5 px-1.5">
          {noun}
          <span className="size-1.5 shrink-0" />
          <span className={cn(nameClass, "min-w-max")} data-fit="name">
            {name}
          </span>
          {space}
        </span>
        <ToggleBody on={on} words probe />
      </div>
    </div>
  );
}

/** The switch's look: its words (when they fit) and the switch, without the behaviour (the probe draws it too). */
function ToggleBody({ on, words, probe = false, children }: { on: boolean; words: boolean; probe?: boolean; children?: ReactNode }) {
  return (
    <span className={cn("flex h-6 shrink-0 items-center rounded-md px-1.5 text-caption", on ? "text-cf-text" : "text-cf-text-muted")}>
      {words && (
        <span className="pr-1.5 whitespace-nowrap" data-fit={probe ? "words" : undefined} data-testid={probe ? undefined : "shell-linked-row-closes-words"}>
          {CLOSES_WITH_THREAD}
        </span>
      )}
      {children ?? <span className="h-3.5 w-6 shrink-0" />}
    </span>
  );
}

/**
 * "Closes with thread" and its switch. The words are the switch's label; when they drop, the
 * switch alone keeps its name in a tooltip (an icon-only control's name: nothing else names it then).
 */
function ClosesToggle({ tabId, on, words }: { tabId: string; on: boolean; words: boolean }) {
  return (
    <label className="flex shrink-0 cursor-pointer rounded-md hover:bg-cf-control-hover/50" data-testid="shell-linked-row-closes" data-on={on || undefined}>
      <ToggleBody on={on} words={words}>
        <Tip label={words ? "" : CLOSES_WITH_THREAD} side="bottom">
          <Switch
            size="sm"
            checked={on}
            aria-label={CLOSES_WITH_THREAD}
            data-testid="shell-linked-row-closes-switch"
            onCheckedChange={(next) => {
              void setClosesWithThread(tabId, next);
            }}
          />
        </Tip>
      </ToggleBody>
    </label>
  );
}
