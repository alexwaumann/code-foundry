import { useState } from "react";
import { Archive, ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, CircleCheck, UserRound, X } from "lucide-react";
import { listEmberArchives, readEmberArchive, type EmberArchive } from "@/ember/api/emberReset";
import { useTabRead } from "@/components/viewer/useTabRead";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sentTime } from "@/lib/format";
import { useEmberStore } from "@/ember/stores/ember";
import "./ember-journal.css";

function Retry({ reload }: { reload: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-cf-warning-text">
      Couldn’t load the archive.
      <Button type="button" variant="outline" size="sm" onClick={reload}>Try again</Button>
    </div>
  );
}

/** One bounded page at a time. Archived content is only ever a text node.
 * In particular, no Markdown links, task pointers, page embeds or composer actions. */
function Transcript({ archive }: { archive: EmberArchive }) {
  // The pages up to this one: where each begins, and how many messages are before it.
  const [pages, setPages] = useState([{ after: "", offset: 0 }]);
  const { after, offset } = pages.at(-1) ?? { after: "", offset: 0 };
  const { data, error, reload } = useTabRead(after, () => readEmberArchive(archive.id, after));
  const next = data?.next;
  return (
    <>
      {error ? <Retry reload={reload} /> : !data ? <p role="status" className="text-body-sm text-cf-text-muted">Loading messages…</p> :
        <ol key={offset} data-testid="ember-archive-messages" aria-label="Archived messages" tabIndex={0}
          className="min-h-0 divide-y divide-cf-divider overflow-y-auto overscroll-contain rounded-lg border border-cf-border">
          {data.messages.map(({ atMs, user, text }, i) => (
            <li key={i} className="flex items-start gap-2.5 px-3 py-2.5">
              {user ? <UserRound aria-hidden className="mt-0.5 size-4 shrink-0 text-cf-text-muted" /> : <span aria-hidden className="cf-ember-dot" />}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <strong className="text-label font-semibold">{user ? "You" : "Ember"}</strong>
                  <time className="text-caption-sm text-cf-text-muted tabular-nums">{sentTime(atMs)}</time>
                </div>
                <p className="selectable mt-1 text-body-sm wrap-anywhere whitespace-pre-wrap text-cf-text-secondary">{text}</p>
              </div>
            </li>
          ))}
        </ol>}
      {(offset > 0 || next != null) && (
        <div className="flex items-center justify-between gap-2 text-caption text-cf-text-muted tabular-nums">
          <Button type="button" variant="ghost" size="xs" aria-label="Earlier messages" disabled={!offset}
            onClick={() => { setPages(pages.slice(0, -1)); }}><ChevronLeft aria-hidden />Earlier</Button>
          <span role="status">{data && `${String(offset + 1)}–${String(offset + data.messages.length)} of ${String(archive.messages)}`}</span>
          <Button type="button" variant="ghost" size="xs" aria-label="Later messages" disabled={next == null}
            onClick={() => { if (next != null) setPages([...pages, { after: next, offset: offset + (data?.messages.length ?? 0) }]); }}>Later<ChevronRight aria-hidden /></Button>
        </div>
      )}
    </>
  );
}

function label(chat: EmberArchive): string {
  const date = new Date(chat.atMs).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });
  return date + " · " + String(chat.messages) + (chat.messages === 1 ? " message" : " messages");
}

function Chats({ chats }: { chats: readonly EmberArchive[] }) {
  const [id, select] = useState("");
  const current = chats.find((chat) => chat.id === id) ?? chats[0];
  if (!current) return <p role="status" className="text-body-sm text-cf-text-muted">No archived chats.</p>;
  return (
    <>
      {chats.length > 1 && (
        <Select value={current.id} onValueChange={select}>
          <SelectTrigger aria-label="Archived chat" className="w-full shrink-0 text-body-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {chats.map((chat) => <SelectItem key={chat.id} value={chat.id}>{label(chat)}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      <Transcript key={current.id} archive={current} />
    </>
  );
}

/** Only the archive index is read until the user opens the dialog. */
export function EmberArchiveLink({ resetId, welcome = false }: { resetId: string; welcome?: boolean }) {
  const archived = useEmberStore(({ reset }) => reset?.resetId === resetId ? reset.archived : undefined);
  const { data, error, reload } = useTabRead(resetId, listEmberArchives);
  // An empty reset creates no archive. Older chats are still in Requests.
  const available = welcome ? archived ?? (data?.some((chat) => chat.id === resetId) || !!error) : !!data?.length || !!error;
  const link = available && (
    <Dialog>
      <DialogTrigger asChild>
        {welcome ? (
          <Button type="button" variant="link" size="xs" className="text-caption text-cf-info-text" data-testid="ember-previous-chat">
            View previous chat<ArrowUpRight aria-hidden />
          </Button>
        ) : (
          <Button type="button" variant="ghost" className="mx-4 mt-2 justify-start gap-2 text-cf-text-secondary" data-testid="ember-archives">
            <Archive aria-hidden />Previous chats<ChevronRight aria-hidden className="ml-auto" />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent data-testid="ember-archive"
        className="top-1/2 flex max-h-[calc(100dvh-2rem)] w-[32rem] -translate-y-1/2 flex-col overflow-hidden sm:max-h-[min(48rem,calc(100dvh-6rem))]">
        <div className="flex min-h-0 flex-col gap-3.5 px-5 py-4">
          <header className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-cf-border bg-cf-surface-raised text-cf-text-secondary">
              <Archive aria-hidden className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>Previous Ember chat</DialogTitle>
              <DialogDescription className="mt-1 text-cf-text-muted">Read only · Excluded from Ember’s memory</DialogDescription>
            </div>
            <DialogClose asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label="Close archive" className="-mr-1 text-cf-text-muted"><X /></Button>
            </DialogClose>
          </header>
          {error ? <Retry reload={reload} /> : data ? <Chats chats={data} /> :
            <p role="status" className="text-body-sm text-cf-text-muted">Loading archive…</p>}
          <p className="text-caption text-cf-text-muted">This transcript may contain details you shared before the reset. No actions or reminders are active here.</p>
        </div>
        <footer className="flex shrink-0 justify-end border-t border-cf-divider px-5 py-3">
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm"><ArrowLeft aria-hidden />{welcome ? "Back to Ember" : "Back to Requests"}</Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  );
  if (!welcome) return link;
  return (
    <div data-testid="ember-reset-notice" className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 px-2 pt-3 text-caption text-cf-text-muted">
      <CircleCheck aria-hidden className="size-3.5 text-cf-success-text" />Ember reset. {link}
    </div>
  );
}
