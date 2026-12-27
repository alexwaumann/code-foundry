import { useContext, useMemo, useRef, useState, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowLeft, ArrowUpRight, ChevronDown, Focus, History, MessagesSquare, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { liveRowKey, resultRowKey } from "@/ember/lib/emberConversation";
import { ownMessage, requestIndex } from "@/ember/lib/emberRequests";
import { threadDraftKey } from "@/lib/threadDraft";
import { focusCiteTarget } from "@/stores/cite";
import type { EmberTaskView } from "@/ember/api/ember";
import { useEmberResetId, useEmberStore } from "@/ember/stores/ember";
import { useThreadStore } from "@/stores/thread";
import { useAgenda } from "./useAgenda";
import { FollowUpsLink } from "./EmberAgendaHost";
import { ReplyToWork } from "./EmberReply";
import { EmberArchiveLink } from "./EmberArchive";
import { jumpToRequestItem } from "./requestJump";
import { EmberFocusContext } from "./useEmberFocus";

const PAGE = 20;

/** Where the keyboard goes when the drawer closes: the composer (a Reply), a request in focus, the agenda, else the menu's button. */
type Return = "compose" | "focus" | "agenda" | null;
const states = { todo: "Queued", doing: "In progress", blocked: "Blocked", done: "Done", cancelled: "Canceled" };

/**
 * Focus on a request (its open work first, else its first), or back to the main chat from the
 * one in focus: the request strip's quick look had it, and this is its home now.
 */
function FocusRequest({ itemId, work, disabled, close }: { itemId: string; work: readonly EmberTaskView[]; disabled: boolean; close: () => void }) {
  const pane = useContext(EmberFocusContext);
  if (!pane) return null;
  const lead = work.find((t) => t.state !== "done" && t.state !== "cancelled") ?? work[0];
  if (pane.target?.id === itemId) return (
    <Button type="button" variant="ghost" size="xs" disabled={pane.busy} onClick={() => { close(); pane.back(); }}>
      <ArrowLeft aria-hidden />Back to main chat
    </Button>
  );
  return (
    <Button type="button" variant="ghost" size="xs" disabled={disabled || !lead || pane.busy || pane.stale}
      onClick={() => { if (lead) { close(); pane.switchTo(lead.id, itemId); } }}>
      <Focus aria-hidden />Focus
    </Button>
  );
}

function RequestHistory({ threadId, close }: { threadId: string; close: (to: Return) => void }) {
  const requests = useEmberStore(({ board }) => board && "status" in board && board.status.threadId === threadId ? board.requests : undefined);
  const tasks = useEmberStore((s) => s.board?.tasks);
  const error = useEmberStore((s) => s.error);
  const messages = useThreadStore(useShallow((s) => {
    const log = s.logs[threadId];
    return log?.order.flatMap((id) => {
      const item = log.byId[id];
      return item && ownMessage(item) ? [item] : [];
    }) ?? [];
  }));
  const index = useMemo(() => requestIndex(requests ?? [], tasks ?? [], messages), [requests, tasks, messages]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [selected, select] = useState("");
  const [missing, setMissing] = useState("");
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const matches = index.filter(({ search }) => terms.every((word) => search.includes(word)));
  function jump(id: string, ...fallbacks: string[]) {
    void (async () => {
      for (const key of [id, ...fallbacks]) {
        if (await jumpToRequestItem(threadId, key)) {
          close(null);
          return;
        }
      }
      setMissing(id);
    })();
  }
  return (
    <>
      <div className="relative mx-4 mt-4">
        <Search aria-hidden className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-cf-text-muted" />
        <Input type="search" aria-label="Search requests" placeholder="Search requests, dates, or results" className="pl-8" value={query}
          onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} />
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {error && <p role="alert" className="text-caption text-cf-warning-text">Couldn’t refresh requests. {error}</p>}
        {!matches.length && !error && <p className="py-6 text-center text-body-sm text-cf-text-muted">
          {index.length ? "No matching requests." : !tasks ? "Loading requests…" : "Work Ember links to your messages will appear here."}
        </p>}
        {matches.slice(0, limit).map(({ request: r, prompt, work, at, messages: notes }) => {
          const open = r.id === selected;
          const done = work.filter((t) => t.state === "done").length;
          const count = work.length ? `${String(done)} of ${String(work.length)} done` : "";
          return (
            <section key={r.id} aria-label={r.title} className="rounded-lg border border-cf-border bg-cf-surface-raised/40 p-3">
              <button type="button" aria-expanded={open} className="flex w-full cursor-pointer items-start gap-2 rounded-sm text-left hover:text-cf-link"
                onClick={() => { select(open ? "" : r.id); setMissing(""); }}>
                <span className="min-w-0 flex-1">
                  <span className="block text-subheading wrap-anywhere">{r.title}</span>
                  <span className="mt-0.5 block text-caption text-cf-text-muted">{[at, count].filter(Boolean).join(" · ")}</span>
                </span>
                <ChevronDown aria-hidden className={`mt-1 size-4 shrink-0 text-cf-text-muted ${open ? "rotate-180" : ""}`} />
              </button>
              {prompt && prompt !== r.title && <p className={`mt-2 text-body-sm wrap-anywhere whitespace-pre-line text-cf-text/85 ${open ? "" : "line-clamp-2"}`}>{prompt}</p>}
              {open && <>
                {work.map((task) => (
                  <button type="button" key={task.id} className="mt-2 block w-full cursor-pointer rounded-md border border-cf-divider px-2.5 py-2 text-left hover:bg-cf-control-hover"
                    onClick={() => { jump(resultRowKey(task.id), liveRowKey(r.itemId)); }}>
                    <span className="flex items-start gap-2 text-label">
                      <span className="min-w-0 flex-1 wrap-anywhere">{task.title}</span>
                      <span className="text-caption text-cf-text-muted">{states[task.state]}</span>
                      <ArrowUpRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    </span>
                    {task.outcome && <span className="mt-1 block text-body-sm wrap-anywhere text-cf-text-muted">{task.outcome}</span>}
                  </button>
                ))}
                {notes.map((note) => (
                  <button type="button" key={note.id} onClick={() => { jump(note.id); }}
                    className={`mt-3 block w-full cursor-pointer rounded-r-md border-l-2 px-2.5 py-1 text-left hover:bg-cf-control-hover ${note.decision ? "border-cf-warning-text/50" : "border-cf-border"}`}>
                    <span className="flex items-center justify-between text-caption text-cf-text-muted">
                      {note.decision ? "Decision" : "Follow-up"}<ArrowUpRight aria-hidden className="size-3.5" />
                    </span>
                    <span className="block text-body-sm wrap-anywhere whitespace-pre-line">{note.text}</span>
                  </button>
                ))}
                {!work.length && !notes.length && <p className="mt-2 text-caption text-cf-text-muted">No linked work yet.</p>}
                {missing && <p role="status" className="mt-2 text-caption text-cf-warning-text">This item isn’t in the loaded conversation.</p>}
              </>}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Button type="button" variant="ghost" size="xs" disabled={prompt === undefined} className="-ml-1 mr-auto text-cf-text-muted"
                  onClick={() => { select(r.id); jump(r.itemId); }}><MessagesSquare aria-hidden />Show in chat</Button>
                <FocusRequest itemId={r.itemId} work={work} disabled={!!error} close={() => { close("focus"); }} />
                <ReplyToWork threadId={threadId} itemId={r.itemId} kind="request" id={r.id} name={r.title} onReply={() => { close("compose"); }} />
              </div>
            </section>
          );
        })}
        {matches.length > limit && <Button type="button" variant="ghost" className="w-full" onClick={() => { setLimit(limit + PAGE); }}>More requests</Button>}
      </div>
    </>
  );
}

/**
 * The Requests drawer, opened from the header's ⋯ menu (EmberMore). The keyboard goes back to
 * `returnTo` (the menu's button) when it closes, to the composer after a Reply, or to the agenda.
 */
export function EmberRequests({ threadId, open, onOpenChange, returnTo }: {
  threadId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const resetId = useEmberResetId(threadId);
  const agenda = useAgenda();
  /** Where the keyboard goes once the dialog has closed; the menu's button without one. */
  const next = useRef<Return>(null);
  const setOpen = onOpenChange;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-3 right-3 bottom-3 left-auto flex w-[28rem] translate-x-0 flex-col overflow-hidden motion-safe:data-[state=open]:slide-in-from-right-4 motion-safe:data-[state=closed]:slide-out-to-right-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.querySelector("input")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const to = next.current;
          next.current = null;
          event.preventDefault();
          if (to === "compose") focusCiteTarget(threadDraftKey(threadId));
          // The focused request's composer takes it (useEmberFocus).
          else if (to !== "focus") {
            // The button first: the agenda gives the keyboard back to what had it.
            returnTo.current?.focus({ preventScroll: true });
            if (to === "agenda") agenda?.show();
          }
        }}>
        <div className="flex items-center gap-3 border-b border-cf-divider bg-linear-to-r from-cf-warning-surface/40 to-transparent p-4">
          <History aria-hidden className="size-5 text-cf-warning-text" />
          <div className="min-w-0 flex-1">
            <DialogTitle>Requests</DialogTitle>
            <DialogDescription className="mt-1 text-cf-text-muted">Pick up where you left off in this chat.</DialogDescription>
          </div>
          <DialogClose asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Close requests"><X /></Button>
          </DialogClose>
        </div>
        <FollowUpsLink open={() => { next.current = "agenda"; setOpen(false); }} />
        {resetId && <EmberArchiveLink resetId={resetId} />}
        <RequestHistory threadId={threadId} close={(to) => { next.current = to; setOpen(false); }} />
      </DialogContent>
    </Dialog>
  );
}
