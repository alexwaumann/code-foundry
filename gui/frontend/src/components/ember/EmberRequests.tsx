import { useContext, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowUpRight, ChevronDown, CornerDownRight, History, MessagesSquare, Search, X } from "lucide-react";
import type { EmberRequestView } from "@/api/ember";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tip } from "@/components/ui/tooltip";
import { liveRowKey, resultRowKey } from "@/lib/emberConversation";
import { ownMessage, requestIndex } from "@/lib/emberRequests";
import { threadDraftKey } from "@/lib/threadDraft";
import { focusCiteTarget } from "@/stores/cite";
import { updateDraft, useDraft } from "@/stores/compose";
import { useEmberEnabled, useEmberResetId, useEmberStore } from "@/stores/ember";
import { useThreadStore } from "@/stores/thread";
import { useAgenda } from "./useAgenda";
import { EmberFocusContext } from "./useEmberFocus";
import { FollowUpsLink } from "./EmberAgendaHost";
import { EmberArchiveLink } from "./EmberArchive";
import { jumpToRequestItem } from "./requestJump";

const PAGE = 20;
const states = { todo: "Queued", doing: "In progress", blocked: "Blocked", done: "Done", cancelled: "Canceled" };

function ContinueButton({ threadId, request, close }: { threadId: string; request: EmberRequestView; close?: () => void }) {
  const enabled = useEmberEnabled();
  const pane = useContext(EmberFocusContext);
  const key = threadDraftKey(threadId);
  const busy = useDraft(key, "phase") !== "idle";
  if (!enabled) return null;
  return (
    <Button type="button" variant={close ? "outline" : "ghost"} size="xs" disabled={busy || pane?.busy}
      onClick={() => {
        pane?.back();
        updateDraft(key, { emberRequest: { threadId, id: request.id, title: request.title } });
        if (close) close();
        else focusCiteTarget(key);
      }}><CornerDownRight aria-hidden />Continue</Button>
  );
}

export function ContinueResult({ threadId, taskId }: { threadId: string; taskId: string }) {
  const request = useEmberStore(({ board }) => board && "status" in board && board.status.threadId === threadId ? board.requests?.find((r) => r.taskIds.includes(taskId)) : undefined);
  return request ? <ContinueButton threadId={threadId} request={request} /> : null;
}

function RequestHistory({ threadId, close }: { threadId: string; close: (compose: boolean) => void }) {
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
          close(false);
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
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="ghost" size="xs" disabled={prompt === undefined} className="-ml-1 text-cf-text-muted"
                  onClick={() => { select(r.id); jump(r.itemId); }}><MessagesSquare aria-hidden />Show in chat</Button>
                <ContinueButton threadId={threadId} request={r} close={() => { close(true); }} />
              </div>
            </section>
          );
        })}
        {matches.length > limit && <Button type="button" variant="ghost" className="w-full" onClick={() => { setLimit(limit + PAGE); }}>More requests</Button>}
      </div>
    </>
  );
}

export function EmberRequests({ threadId, className }: { threadId: string; className: string }) {
  const [open, setOpen] = useState(false);
  const resetId = useEmberResetId(threadId);
  const agenda = useAgenda();
  const trigger = useRef<HTMLButtonElement>(null);
  /** Where the keyboard goes once the dialog has closed; the button that opened it without one. */
  const next = useRef<"compose" | "agenda" | null>(null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="xs" className={className} aria-label="Requests" data-testid="ember-requests">
          <History aria-hidden /><span className="cf-ember-action-label">Requests</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="top-3 right-3 bottom-3 left-auto flex w-[28rem] translate-x-0 flex-col overflow-hidden motion-safe:data-[state=open]:slide-in-from-right-4 motion-safe:data-[state=closed]:slide-out-to-right-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.querySelector("input")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const to = next.current;
          next.current = null;
          if (!to) return;
          event.preventDefault();
          if (to === "compose") focusCiteTarget(threadDraftKey(threadId));
          else {
            // The button first: the agenda gives the keyboard back to what had it.
            trigger.current?.focus({ preventScroll: true });
            agenda?.show();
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
        <RequestHistory threadId={threadId} close={(reply) => { next.current = reply ? "compose" : null; setOpen(false); }} />
      </DialogContent>
    </Dialog>
  );
}

export function RequestReference({ threadId }: { threadId: string }) {
  const key = threadDraftKey(threadId);
  const request = useDraft(key, "emberRequest");
  const busy = useDraft(key, "phase") !== "idle";
  if (request?.threadId !== threadId) return null;
  return (
    <div className="pb-2" data-testid="ember-request-reference">
      <div className="flex items-center gap-2 rounded-md border bg-cf-surface-raised py-1 pr-1 pl-2.5 text-caption">
        <CornerDownRight aria-hidden className="size-3.5 shrink-0 text-cf-warning-text" />
        <span className="shrink-0 text-cf-text-muted">Continuing</span>
        <Tip label={request.title} whenTruncated><span className="flex-1 truncate">{request.title}</span></Tip>
        <Button type="button" size="icon-xs" variant="ghost" disabled={busy} aria-label="Remove request reference"
          onClick={() => { updateDraft(key, { emberRequest: undefined }); focusCiteTarget(key); }}><X /></Button>
      </div>
    </div>
  );
}
