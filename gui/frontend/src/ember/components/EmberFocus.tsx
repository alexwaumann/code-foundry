import { useContext, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, FileText, Focus, MessagesSquare, PanelRightOpen, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { runCommandForResult } from "@/stores/commands";
import { useEmberStore } from "@/ember/stores/ember";
import { THREAD_COMMANDS, threadContext } from "@/stores/threadActions";
import { draftBusy, EmberFocusContext, linkedRequest, type FocusSummary } from "./useEmberFocus";

export function PreviewButton({ taskId }: { taskId: string }) {
  const pane = useContext(EmberFocusContext);
  if (!pane) return null;
  const selected = pane.taskId === taskId;
  return (
    <Button type="button" size="xs" variant={selected ? "secondary" : "outline"} disabled={pane.busy}
      aria-expanded={selected} onClick={() => { if (selected) pane.close(); else pane.preview(taskId); }}>
      <PanelRightOpen aria-hidden />{selected ? "Hide preview" : "Open preview"}
    </Button>
  );
}

export function FocusCrumb() {
  const pane = useContext(EmberFocusContext);
  const Icon = pane?.target ? Focus : MessagesSquare;
  const title = pane?.target?.title || "Main chat";
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5 text-caption text-cf-text-muted", pane?.target && "text-cf-warning-text")}>
      <ChevronRight className="size-3 shrink-0 text-cf-text-muted" aria-hidden /><Icon aria-hidden className="size-3.5 shrink-0" />
      <Tip label={title} whenTruncated><span className="truncate">{title}</span></Tip>
    </span>
  );
}

export function FocusBar() {
  const pane = useContext(EmberFocusContext);
  if (!pane) return null;
  return <>
    {(pane.taskId || pane.target) && <Destination />}
    {pane.summary && <SummaryOffer key={pane.summary.target.id} item={pane.summary} />}
  </>;
}

function Destination() {
  const pane = useContext(EmberFocusContext);
  if (!pane) return null;
  const { target, request, back, focus, busy, available } = pane;
  const Icon = target ? Focus : MessagesSquare;
  return (
    <div data-testid="ember-focus-bar" className={cn(
      "@container flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-t-lg border-b border-cf-divider bg-cf-surface-raised/60 py-1.5 pr-2 pl-3 text-caption",
      target && "border-cf-warning/25 bg-linear-to-r from-cf-warning/15 to-transparent",
    )}>
      <span role="status" className={cn("flex min-w-0 flex-1 items-center gap-1.5 font-medium text-cf-text-muted", target && "text-cf-warning-text")}>
        <Icon aria-hidden className="size-3.5 shrink-0" /><span className={cn("shrink-0", target && "@max-[370px]:sr-only")}>{target ? "In focus" : "Main chat"}</span>
        {target && <Tip label={target.title} whenTruncated><span className="truncate text-cf-text">{target.title}</span></Tip>}
      </span>
      {target ? (
        <Button type="button" size="xs" variant="outline" data-compose-stop onClick={back} disabled={busy} aria-label="Back to main chat">
          <ArrowLeft aria-hidden />Back to main chat<Kbd size="sm" variant="inherit" className="@max-[310px]:hidden">Esc</Kbd>
        </Button>
      ) : request ? (
        <Button type="button" size="xs" variant="outline" data-compose-stop className="min-w-0 max-w-[64%]" disabled={busy || !available} onClick={focus}>
          <Focus aria-hidden /><Tip label={request.title} whenTruncated><span className="truncate">Focus on {request.title}</span></Tip>
        </Button>
      ) : <span className="text-cf-text-muted">Preview only</span>}
      {target && request && request.itemId !== target.id && (
        <Button type="button" size="xs" variant="outline" data-compose-stop className="min-w-0 max-w-full basis-full justify-start"
          disabled={busy || !available || pane.stale} onClick={focus}>
          <Focus aria-hidden /><Tip label={request.title} whenTruncated><span className="truncate">Switch focus to {request.title}</span></Tip>
        </Button>
      )}
    </div>
  );
}

/** Back has already happened. Only Share sends, with neither draft's routing,
 * attachments or text. Closing the popover leaves its edits available. */
function SummaryOffer({ item }: { item: FocusSummary }) {
  const pane = useContext(EmberFocusContext);
  const [text, edit] = useState(item.text);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { threadId, id, title } = item.target;
  const available = useEmberStore(({ board, error }) => !error && linkedRequest(board, threadId, item.taskId)?.itemId === id);
  if (!pane) return null;
  const { saveSummary, draftKey, bridge, editor } = pane;
  function skip() {
    saveSummary(item, null);
    editor.current?.focus();
  }
  async function share() {
    if (!text.trim() || sending.current || draftBusy(draftKey)) return;
    const state = useEmberStore.getState();
    if (state.error || linkedRequest(state.board, threadId, item.taskId)?.itemId !== id) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const sent = await runCommandForResult(THREAD_COMMANDS.send, { thread: threadId, text: text.trim() }, { ctx: threadContext(threadId), quiet: true });
    if (sent) {
      saveSummary(item, null);
      // A slow send may finish after the reader resumed a request.
      if (trigger.current) {
        bridge?.jump();
        editor.current?.focus();
      }
    } else {
      sending.current = false;
      setBusy(false);
      setError("Summary wasn’t sent. Try again.");
    }
  }
  return (
    <div className="flex min-w-0 items-center gap-1 border-b border-cf-divider bg-cf-surface-raised/40 px-2 py-1">
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" ref={trigger} size="xs" variant="ghost" data-compose-stop className="min-w-0 flex-1 justify-start text-cf-text">
            <FileText aria-hidden className="text-cf-text-muted" />Review summary
            <Tip label={title} whenTruncated><span className="truncate font-normal text-cf-text-muted">· {title}</span></Tip>
          </Button>
        </PopoverTrigger>
        <PopoverContent aria-label="Focus summary" side="top" collisionPadding={12}
          className="max-h-[var(--radix-popover-content-available-height)] w-96 max-w-[clamp(16rem,100vw-6rem,24rem)] space-y-2.5 overflow-y-auto p-3">
          <div className="text-subheading">Edit summary</div>
          <Textarea aria-label="Edit summary" rows={8} className="resize-none text-body-sm" value={text} disabled={busy} onChange={(event) => { edit(event.target.value); saveSummary(item, event.target.value); }} />
          {(!available || error) && <p role="alert" className="text-caption text-cf-warning-text">{available ? error : "This request is unavailable."}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={skip}>Skip</Button>
            <Button type="button" size="sm" disabled={!available || busy || pane.busy || !text.trim()} onClick={() => { void share(); }}>
              <Send aria-hidden />Share in main chat
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <Button type="button" data-compose-stop variant="ghost" size="xs" aria-label="Skip summary" disabled={busy} onClick={skip} className="text-cf-text-muted">Skip</Button>
    </div>
  );
}
