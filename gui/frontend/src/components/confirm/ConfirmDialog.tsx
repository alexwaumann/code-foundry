import { CircleCheck, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { useArmed } from "./useArmed";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { answerAlternate, answerConfirm, useConfirmStore, type ConfirmLookTone } from "@/stores/confirm";

type Pending = NonNullable<ReturnType<typeof useConfirmStore.getState>["pending"]>;

/** A question's look by its tone (ConfirmRequest.tone): its icon, and its confirm button's colours. */
interface ConfirmLook {
  icon: LucideIcon;
  iconClass: string;
  variant: "destructive" | "default";
  confirmClass?: string;
}

/** "warning" is a request without a tone: it ends or deletes something. */
const looks: Record<ConfirmLookTone | "warning", ConfirmLook> = {
  warning: { icon: TriangleAlert, iconClass: "text-cf-error-text", variant: "destructive" },
  // A step forward (a merge): the success tone, as the merge button that asked.
  success: { icon: CircleCheck, iconClass: "text-cf-success-text", variant: "default", confirmClass: "bg-cf-success text-cf-success-foreground hover:bg-cf-success/90" },
  // A change that loses nothing (Threads open as): calm, the plain primary button.
  neutral: { icon: Info, iconClass: "text-cf-info-text", variant: "default" },
};

/** The dialog's content, one per request: a new request starts over with its focus and its wait. */
function ConfirmBody({ pending }: { pending: Pending | null }) {
  const guarded = pending?.guarded === true;
  const focusCancel = guarded || pending?.initialFocus === "cancel";
  const armed = useArmed(guarded);
  const look = looks[pending?.tone ?? "warning"];
  return (
    <>
      <div className="flex gap-3">
        <look.icon className={cn("mt-0.5 size-5 shrink-0", look.iconClass)} aria-hidden data-testid="confirm-icon" data-tone={pending?.tone ?? "warning"} />
        <div className="min-w-0 space-y-2">
          <DialogTitle>{pending?.title}</DialogTitle>
          <DialogDescription className="max-h-96 overflow-y-auto break-words whitespace-pre-wrap">{pending?.message}</DialogDescription>
          {pending?.caller && (
            <p className="text-caption-sm" data-testid="confirm-caller">
              Asked by {pending.caller}
            </p>
          )}
          {pending?.callerDetail && (
            <p className="text-caption-sm break-words" data-testid="confirm-caller-detail">
              {pending.callerDetail}
            </p>
          )}
        </div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          autoFocus={focusCancel}
          data-confirm-default={focusCancel || undefined}
          onClick={() => {
            answerConfirm(false);
          }}
          data-testid="confirm-cancel"
        >
          {pending?.cancelLabel ?? "Cancel"}
        </Button>
        {pending?.alternateLabel && (
          <Button variant="destructive" size="sm" disabled={!armed} onClick={answerAlternate} data-confirm-answer data-testid="confirm-alternate">
            {pending.alternateLabel}
          </Button>
        )}
        <Button
          variant={pending?.alternateLabel ? "default" : look.variant}
          className={pending?.alternateLabel ? undefined : look.confirmClass}
          size="sm"
          autoFocus={pending !== null && !focusCancel}
          data-confirm-default={!focusCancel || undefined}
          disabled={!armed}
          onClick={() => {
            answerConfirm(true);
          }}
          data-confirm-answer
          data-testid="confirm-ok"
        >
          {pending?.confirmLabel ?? "Confirm"}
        </Button>
      </div>
    </>
  );
}

/**
 * Asks before a destructive command runs (Command.requires_confirmation). The confirm
 * button has focus, so Enter confirms and Escape cancels. A request's tone sets its look:
 * a warning (red icon, destructive button) unless the command says it is a step forward
 * ("success": pr.merge, pr.auto-merge), asked in the success tone, or the GUI asks about a
 * change that loses nothing ("neutral": switching Threads open as), asked calmly. A three-way prompt
 * (requestChoice) also has its alternate, which is then the destructive one. A guarded
 * request (stores/confirm.ts) has Cancel focused instead, so Enter and Space say no, its
 * Confirm waits (useArmed), and its colours are fixed (.cf-guarded in index.css, a fixed
 * green set for the success tone): what asked may be able to change the theme, and the
 * question has to stay readable.
 */
export function ConfirmDialog() {
  const pending = useConfirmStore((s) => s.pending);
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) answerConfirm(false);
      }}
    >
      <DialogContent
        className={cn("max-w-md p-5", pending?.centered && "top-1/2 -translate-y-1/2", pending?.guarded && "cf-guarded")}
        onOpenAutoFocus={(e) => {
          // A dialog underneath can trap React's autoFocus until Radix hands focus over.
          if (!pending?.initialFocus || !(e.currentTarget instanceof HTMLElement)) return;
          e.preventDefault();
          e.currentTarget.querySelector<HTMLElement>("[data-confirm-default]")?.focus();
        }}
        data-tone={pending?.tone}
        data-testid="confirm-dialog"
      >
        <ConfirmBody key={pending?.seq} pending={pending} />
      </DialogContent>
    </Dialog>
  );
}
