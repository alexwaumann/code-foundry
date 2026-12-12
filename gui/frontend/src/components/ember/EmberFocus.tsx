import { useContext } from "react";
import { ArrowLeft, ChevronRight, Focus, MessagesSquare, PanelRightOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { EmberFocusContext } from "./useEmberFocus";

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
  if (!pane?.taskId) return null;
  const { target, request, back, focus, busy, available } = pane;
  const Icon = target ? Focus : MessagesSquare;
  return (
    <div data-testid="ember-focus-bar" className={cn(
      "@container flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-t-lg border-b border-cf-divider bg-cf-surface-raised/60 py-1.5 pr-2 pl-3 text-caption",
      target && "border-cf-warning/25 bg-linear-to-r from-cf-warning/15 to-transparent",
    )}>
      <span role="status" className={cn("flex min-w-0 flex-1 items-center gap-1.5 font-medium text-cf-text-muted", target && "text-cf-warning-text")}>
        <Icon aria-hidden className="size-3.5 shrink-0" /><span className="shrink-0">{target ? "In focus" : "Main chat"}</span>
        {target && <Tip label={target.title} whenTruncated><span className="truncate text-cf-text @max-[370px]:hidden">{target.title}</span></Tip>}
      </span>
      {target ? (
        <Button type="button" size="xs" variant="outline" onClick={back} disabled={busy} aria-label="Back to main chat">
          <ArrowLeft aria-hidden />Back to main chat<Kbd size="sm" variant="inherit" className="@max-[310px]:hidden">Esc</Kbd>
        </Button>
      ) : request ? (
        <Button type="button" size="xs" variant="outline" className="min-w-0 max-w-[64%]" disabled={busy || !available} onClick={focus}>
          <Focus aria-hidden /><Tip label={request.title} whenTruncated><span className="truncate">Focus on {request.title}</span></Tip>
        </Button>
      ) : <span className="text-cf-text-muted">Preview only</span>}
    </div>
  );
}
