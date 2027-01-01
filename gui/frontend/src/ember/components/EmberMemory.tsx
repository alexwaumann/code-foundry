import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, BookmarkPlus, BookOpen, Check, ChevronDown, Folder, History, ListTodo, LockKeyhole, MessagesSquare, Plus, RefreshCw, Search, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { kinds, memoryArgs, memoryKinds, memorySources, readMemories, sourceText, validEntry, type EmberMemoryEntry } from "@/ember/lib/emberMemory";
import { cn } from "@/lib/utils";
import { runCommandForResult } from "@/stores/commands";
import { keepMemoryDraft, latestMemoryDraft, memoryDraft } from "@/ember/stores/emberNotes";
import { getThreadItems } from "@/stores/thread";
import { threadContext } from "@/stores/threadActions";

const icons = { personal: UserRound, project: Folder, working: ListTodo, historical: History };
const examples = {
  personal: "How should Ember work with you?",
  project: "Which convention or decision should Ember follow?",
  working: "What should Ember keep track of?",
  historical: "What happened, and why did it matter?",
};
const secondary = "text-caption text-cf-text-muted hover:text-cf-text";

function MemoryEditor({ draft, sources, busy, cancel, save }: {
  draft: EmberMemoryEntry;
  sources: ReadonlyMap<string, string>;
  busy: boolean;
  cancel: () => void;
  save: (entry: EmberMemoryEntry) => void;
}) {
  const [entry, change] = useState(() => memoryDraft(draft)?.entry ?? draft);
  const setEntry = (next: EmberMemoryEntry) => {
    change(next);
    keepMemoryDraft(draft, next);
  };
  const [choosing, setChoosing] = useState(false);
  const [query, setQuery] = useState("");
  const editing = !!draft.id;
  const tooLong = new TextEncoder().encode(entry.text.trim()).length > 4000;
  const matches = choosing ? Array.from(sources).filter(([, text]) => text.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8) : [];
  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (entry.text.trim() && !busy && !choosing && !tooLong) save(entry);
      }}
    >
      <div className="flex items-center gap-2">
        <Button type="button" size="icon-xs" variant="ghost" onClick={cancel} aria-label="Back to memories" disabled={busy}><ArrowLeft /></Button>
        <h3 className="text-subheading">{editing ? "Edit memory" : "New memory"}</h3>
      </div>
      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Memory type">
        {kinds.map((kind) => {
          const Icon = icons[kind];
          return (
            <Button
              key={kind} type="button" size="sm" variant="outline" disabled={busy}
              className="justify-start aria-pressed:border-cf-info/50 aria-pressed:bg-cf-info-surface aria-pressed:text-cf-info-text"
              aria-pressed={entry.kind === kind} onClick={() => { setEntry({ ...entry, kind }); }}
            >
              <Icon aria-hidden />{memoryKinds[kind]}
            </Button>
          );
        })}
      </div>
      {(entry.kind !== "personal" || draft.project || entry.project) && (
        <label className="flex flex-col gap-1.5 text-label">
          Project
          <Input value={entry.project ?? ""} onChange={(event) => { setEntry({ ...entry, project: event.target.value }); }} disabled={busy} placeholder="Optional project name" />
        </label>
      )}
      <label className="flex flex-col gap-1.5 text-label">
        What should Ember remember?
        <Textarea rows={4} value={entry.text} disabled={busy} aria-invalid={tooLong} onChange={(event) => { setEntry({ ...entry, text: event.target.value }); }} placeholder={examples[entry.kind]} />
      </label>
      {tooLong && <p className="text-caption text-cf-warning-text" role="alert">Shorten the note to 4,000 bytes or fewer. Your original message will stay intact.</p>}
      {!editing && sources.size > 0 && (
        <div>
          <Button type="button" size="xs" variant="ghost" className={secondary} aria-expanded={choosing} disabled={busy} onClick={() => { setChoosing(!choosing); }}>
            <MessagesSquare aria-hidden />{entry.source ? "Change source" : "Use a message from this chat"}<ChevronDown aria-hidden />
          </Button>
          {choosing ? (
            <div className="mt-1 rounded-lg border p-1">
              <Input type="search" value={query} aria-label="Search your messages" placeholder="Search your messages" onChange={(event) => { setQuery(event.target.value); }} />
              <div className="mt-1 max-h-44 overflow-y-auto">
                {!matches.length && <p className="px-2 py-3 text-caption text-cf-text-muted">No matching messages.</p>}
                {matches.map(([source, text]) => (
                  <button
                    type="button" key={source} className="block w-full rounded-md px-2 py-1.5 text-left text-body-sm wrap-anywhere hover:bg-cf-control-hover"
                    onClick={() => { setEntry({ ...entry, text, source }); setChoosing(false); }}
                  >
                    <span className="line-clamp-2">{text}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : entry.source && <blockquote className="mt-2 line-clamp-3 border-l-2 pl-3 text-caption wrap-anywhere text-cf-text-muted">{sourceText(entry.source, sources)}</blockquote>}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={cancel} disabled={busy}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!entry.text.trim() || busy || choosing || tooLong}>{editing ? "Save changes" : "Remember"}</Button>
      </div>
    </form>
  );
}

function MemoryRow({ entry, sources, busy, edit, forget, share }: {
  entry: EmberMemoryEntry;
  sources: ReadonlyMap<string, string>;
  busy: boolean;
  edit: () => void;
  forget: () => void;
  share: () => void;
}) {
  const [sharing, setSharing] = useState(false);
  const [source, setSource] = useState(false);
  const Icon = icons[entry.kind];
  return (
    <article className="py-3.5" data-testid="ember-memory-entry">
      <div className="flex items-center gap-1.5 text-caption font-medium text-cf-text-muted">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{memoryKinds[entry.kind]}{entry.project && ` · ${entry.project}`}</span>
        {entry.date && <span className="ml-auto text-caption-sm font-normal tabular-nums">{entry.date}</span>}
      </div>
      <p className="my-1.5 text-body wrap-anywhere whitespace-pre-wrap">{entry.text}</p>
      {source && entry.source && (
        <blockquote className="my-2 border-l-2 border-cf-info/50 pl-3 text-caption wrap-anywhere whitespace-pre-wrap text-cf-text-muted">
          {sources.has(entry.source) && <div className="mb-1 font-medium">Your message</div>}
          {sourceText(entry.source, sources)}
        </blockquote>
      )}
      {sharing ? (
        <div className="rounded-lg border bg-cf-surface p-3">
          <h4 className="text-label">Copy to all threads?</h4>
          <p className="mt-1 text-caption text-cf-text-muted">Every project will get this preference. The copy stays in Settings → Memory if you edit or forget it here.</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" size="xs" disabled={busy} onClick={() => { setSharing(false); }}>Cancel</Button>
            <Button size="xs" disabled={busy} onClick={() => { setSharing(false); share(); }}>Copy to all threads</Button>
          </div>
        </div>
      ) : (
        <div className="-mx-1.5 flex flex-wrap items-center">
          {entry.source && (
            <Button size="xs" variant="ghost" className={secondary} aria-expanded={source} onClick={() => { setSource(!source); }}>
              Source<ChevronDown className={cn(source && "rotate-180")} aria-hidden />
            </Button>
          )}
          <span className="flex-1" />
          {entry.kind === "personal" && <Button size="xs" variant="ghost" className={secondary} disabled={busy} onClick={() => { setSharing(true); }}>Share</Button>}
          <Button size="xs" variant="ghost" className={secondary} disabled={busy} onClick={edit}>Edit</Button>
          <Button size="xs" variant="ghost" className={secondary} disabled={busy} onClick={forget}>Forget</Button>
        </div>
      )}
    </article>
  );
}

async function listMemories(threadId: string) {
  const result = await runCommandForResult("ember.memory.list", {}, { ctx: threadContext(threadId), quiet: true });
  // New notes are appended to the file. Keep the latest one in view after saving.
  if (!result) return null;
  return readMemories(result.resultJson)?.reverse().sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")) ?? null;
}

type Notice = { text: string; undo?: EmberMemoryEntry };

/** An edit in another window can have kept the id. Restore what was actually removed. */
function forgotten(json: string, fallback: EmberMemoryEntry): EmberMemoryEntry {
  try {
    const returned: unknown = JSON.parse(json);
    if (validEntry(returned) && returned.id === fallback.id) return returned;
  } catch {
    // A command with no structured result still succeeded.
  }
  return fallback;
}

function MemoryLibrary({ threadId, initial }: { threadId: string; initial: EmberMemoryEntry | null }) {
  const [entries, setEntries] = useState<EmberMemoryEntry[] | null>();
  const [sources] = useState(() => memorySources(getThreadItems(threadId)));
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState(() => initial ?? latestMemoryDraft()?.base ?? null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    // A bookmark opens directly in the editor. Avoid an older list read racing its save.
    if (draft) return;
    let live = true;
    void listMemories(threadId).then((next) => {
      if (live) setEntries(next);
    });
    return () => { live = false; };
  }, [reload, draft, threadId]);

  /** `done`: the memory whose editor this finishes, or that is gone. */
  async function write(command: string, args: Record<string, string>, success: Notice, done?: EmberMemoryEntry) {
    setBusy(true);
    try {
      const result = await runCommandForResult(command, args, { ctx: threadContext(threadId), quiet: true });
      if (!result) return;
      if (done) keepMemoryDraft(done);
      setDraft(null);
      setNotice(success.undo ? { ...success, undo: forgotten(result.resultJson, success.undo) } : success);
      if (command !== "memory.add") {
        setEntries(undefined);
        setReload((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  const filtered = entries?.filter((e) => [memoryKinds[e.kind], e.text, e.project].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  if (draft) {
    return (
      <MemoryEditor
        draft={draft} sources={sources} busy={busy}
        cancel={() => {
          keepMemoryDraft(draft);
          setDraft(null);
        }}
        save={(entry) => {
          setQuery("");
          void write(entry.id ? "ember.memory.edit" : "ember.memory.add", memoryArgs(entry, !!entry.id), { text: entry.id ? "Memory updated" : "Saved for Ember" }, draft);
        }}
      />
    );
  }
  return (
    <>
      <div className="flex gap-2 px-4 pt-4">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-cf-text-muted" />
          <Input type="search" className="pl-8" placeholder="Search memories" aria-label="Search memories" value={query} onChange={(event) => { setQuery(event.target.value); }} />
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDraft({ id: "", kind: "personal", text: "" }); }}>
          <Plus aria-hidden />New memory
        </Button>
      </div>
      {notice && (
        <div className="mx-4 mt-2 flex items-center gap-1 rounded-md bg-cf-success-surface px-2 py-1.5 text-caption text-cf-success-text" role="status">
          <Check aria-hidden className="size-3.5" />{notice.text}
          <span className="flex-1" />
          {notice.undo && <Button size="xs" variant="ghost" disabled={busy} onClick={() => {
            if (notice.undo) void write("ember.memory.add", memoryArgs(notice.undo, false), { text: "Memory restored" });
          }}>Undo</Button>}
          <Button size="icon-xs" variant="ghost" onClick={() => { setNotice(null); }} aria-label="Dismiss"><X /></Button>
        </div>
      )}
      <div className="min-h-0 flex-1 divide-y divide-cf-divider overflow-y-auto px-4 pb-4">
        {entries === undefined ? <p className="py-4 text-caption text-cf-text-muted">Loading memories…</p>
          : entries === null ? (
            <div className="flex items-center justify-between py-4 text-caption">
              Couldn’t load memories.
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => { setEntries(undefined); setReload(reload + 1); }}><RefreshCw />Retry</Button>
            </div>
          ) : !entries.length ? (
            <div className="mx-auto mt-12 max-w-64 text-center">
              <BookOpen aria-hidden className="mx-auto mb-3 size-6 text-cf-text-muted" />
              <h3 className="text-subheading">What should carry over?</h3>
              <p className="mt-1 text-body-sm text-pretty text-cf-text-muted">Save a preference, a project decision or something to follow up on. You can start with a message from this chat.</p>
            </div>
          ) : !filtered?.length ? <p className="py-4 text-caption text-cf-text-muted">No matching memories.</p>
          : filtered.map((entry) => (
            <MemoryRow
              key={entry.id} entry={entry} sources={sources} busy={busy}
              edit={() => { setDraft(entry); }}
              forget={() => { void write("ember.memory.remove", { id: entry.id }, { text: "Memory forgotten", undo: entry }, entry); }}
              share={() => { void write("memory.add", { text: entry.text }, { text: "Copied to all threads" }); }}
            />
          ))}
      </div>
    </>
  );
}

export function RememberPrompt({ onClick }: { onClick: () => void }) {
  return (
    <Tip label="Remember in Ember">
      <button type="button" className="ib" aria-label="Remember in Ember" data-testid="ember-remember-prompt" onClick={onClick}>
        <BookmarkPlus aria-hidden />
      </button>
    </Tip>
  );
}

/** One drawer for the header and for all prompts, even when a virtual row unmounts. */
/**
 * What Ember remembers, opened from the header's ⋯ menu (EmberMore) or with a draft from a
 * message's Remember (`initial`). The keyboard goes back to `returnTo` (the menu's button).
 */
export function EmberMemory({ threadId, open, onOpenChange, returnTo, initial = null, clear }: {
  threadId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo: RefObject<HTMLElement | null>;
  initial?: EmberMemoryEntry | null;
  clear?: () => void;
}) {
  const previous = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open || !!initial} onOpenChange={(next) => {
      onOpenChange(next);
      if (!next) clear?.();
    }}>
      <DialogContent frame={false} className="top-3 right-3 bottom-3 left-auto flex w-[26rem] translate-x-0 flex-col overflow-hidden motion-safe:data-[state=open]:slide-in-from-right-4 motion-safe:data-[state=closed]:slide-out-to-right-4"
        onOpenAutoFocus={() => { previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => {
          // Back to a message's Remember; opened from the menu (whose item has gone), to its button.
          if (previous.current?.isConnected && previous.current !== document.body) return;
          event.preventDefault();
          returnTo.current?.focus({ preventScroll: true });
        }}>
        <div className="flex items-center gap-3 border-b border-cf-divider bg-linear-to-r from-cf-warning-surface/40 to-transparent p-4">
          <BookOpen aria-hidden className="size-5 text-cf-warning-text" />
          <div className="flex-1">
            <DialogTitle>What Ember remembers</DialogTitle>
            <DialogDescription className="mt-1 flex items-center gap-1.5 text-cf-text-muted">
              <LockKeyhole aria-hidden className="size-3" />Private to Ember by default
            </DialogDescription>
          </div>
          <Tip label="Close memory">
            <DialogClose asChild>
              <Button size="icon-sm" variant="ghost" aria-label="Close memory"><X /></Button>
            </DialogClose>
          </Tip>
        </div>
        <MemoryLibrary threadId={threadId} initial={initial} />
        <p className="shrink-0 border-t border-cf-divider px-4 py-3 text-caption text-cf-text-muted">
          Ember loads these notes at the start of each session. Forgetting a note leaves your conversation intact.
        </p>
      </DialogContent>
    </Dialog>
  );
}
