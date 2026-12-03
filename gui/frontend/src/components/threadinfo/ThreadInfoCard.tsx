import { cn } from "@/lib/utils";
import { ContextGroup, RunContextGroup } from "./ContextGroup";
import { GitGroup } from "./GitGroup";
import { LineageGroup, RunLineageGroup } from "./LineageGroup";
import { McpGroup } from "./McpGroup";
import { PlaceGroup } from "./PlaceGroup";
import { ShellsGroup } from "./ShellsGroup";

/**
 * The thread info card (docs/notes/thread-info-card.md, design docs/sketches/thread-info
 * v14): a 320px column laid over the right of the conversation, in the sidebar's colour.
 * Groups follow each other with a divider and no headings; a group or row with nothing to
 * say is left out. Read-only facts and the commands that already exist: it adds no user
 * action of its own.
 *
 * It is a sibling of the timeline's scroller in the thread body, placed over the body's
 * right (docs/notes/thread-info-own-scroll.md): the conversation keeps clear of it
 * (ThreadPane sets --ti-inset) and the list's scrollbar stays at the pane's edge, in the
 * card's 12px gutter (--ti-gutter). The thread's find bar, while open, takes the column's
 * top and the card starts under it (--ti-find, ThreadPane). The aside is exactly the
 * card's box, 12px in from the body's top (under the find bar) and bottom, so a wheel in
 * the strips around the card reaches the list. A wheel over the card is the card's alone:
 * no scrollable box holds it but the aside, which scrolls while the card is taller than
 * the pane, and at its end (or over a shorter card) nothing moves. The aside takes pointer
 * events itself: WebKit hands a wheel a scroller cannot use to whatever is under the
 * pointer, skipping a `pointer-events: none` box, so a pass-through aside let the list
 * take it. Without room beside the conversation the same content floats over it instead
 * (ThreadInfoOverlay), which scrolls only itself too.
 */
export function ThreadInfoCard({ threadId, runId }: { threadId: string; runId?: string }) {
  return (
    <aside
      className="absolute top-[calc(0.75rem+var(--ti-find,0px))] right-(--ti-gutter) z-10 flex max-h-[calc(100%-1.5rem-var(--ti-find,0px))] w-[calc(var(--ti-card)-var(--ti-gutter))] flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      aria-label="Thread info"
      data-testid="thread-info"
    >
      <ThreadInfoContent threadId={threadId} runId={runId} className="rounded-lg border bg-cf-sidebar" />
    </aside>
  );
}

/**
 * The card's groups, in the inline column's box or the overlay's. `runId`: the card of one
 * of the thread's subagent runs (SubagentPane), read-only: where it runs and what it may be
 * viewed in, its lineage, and its own context and cost. No shells, MCP or actions, which
 * are the thread's, and nothing that changes the thread (docs/notes/subagent-as-thread.md).
 */
export function ThreadInfoContent({ threadId, runId, className }: { threadId: string; runId?: string | undefined; className?: string }) {
  if (runId !== undefined)
    return (
      <div className={cn("flex flex-none flex-col py-1", className)} data-testid="thread-info-card" data-read-only="">
        <PlaceGroup threadId={threadId} readOnly />
        <GitGroup threadId={threadId} readOnly />
        <RunLineageGroup threadId={threadId} runId={runId} />
        <RunContextGroup threadId={threadId} runId={runId} />
      </div>
    );
  return (
    <div className={cn("flex flex-none flex-col py-1", className)} data-testid="thread-info-card">
      <PlaceGroup threadId={threadId} />
      <GitGroup threadId={threadId} />
      <ShellsGroup threadId={threadId} />
      <LineageGroup threadId={threadId} />
      <McpGroup threadId={threadId} />
      <ContextGroup threadId={threadId} />
    </div>
  );
}
