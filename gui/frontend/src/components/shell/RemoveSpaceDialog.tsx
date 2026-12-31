import { useState } from "react";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDrawnValue } from "@/lib/dialogDrawn";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { removeSpace } from "@/shell/spaceActions";
import { defaultRemoveTarget, removeSpaceSummary, threadsOfSpace, type RemoveChoice } from "@/shell/spaces";
import { useLayoutStore } from "@/stores/layout";
import { closeRemoveSpaceDialog, finishRemoveSpaceDialog, useRemoveSpaceDialogStore } from "@/stores/removeSpaceDialog";
import { useThreadsStore, type ThreadsData } from "@/stores/threads";

/** The user's own threads that are not archived (space.remove moves or archives these), joined for a narrow selector. */
function ownThreads(s: ThreadsData): string {
  return s.order.filter((id) => {
    const t = s.byId[id];
    return t !== undefined && !t.createdBy && t.archivedAtMs === null;
  }).join("\n");
}

/** The question's body: what closes, and what happens to the threads. */
function Body({ spaceId }: { spaceId: string }) {
  const [busy, setBusy] = useState(false);
  // Removing changes all of these at once: the question stays as it was asked until it has gone.
  const order = useDrawnValue(useLayoutStore((s) => s.spaceOrder), busy);
  const spaces = useDrawnValue(useLayoutStore((s) => s.spaces), busy);
  const tabs = useDrawnValue(useLayoutStore((s) => Object.values(s.panes).reduce((n, p) => (p.spaceId === spaceId ? n + p.tabIds.length : n), 0)), busy);
  const own = useThreadsStore(ownThreads);
  const threads = useDrawnValue(useLayoutStore((s) => threadsOfSpace(own ? own.split("\n") : [], spaceId, s).length), busy);
  const others = order.filter((id) => id !== spaceId);
  // A caller's ask may say where the threads go, or to archive them (stores/removeSpaceDialog).
  const given = useRemoveSpaceDialogStore((s) => s.given);
  const asked = useRemoveSpaceDialogStore((s) => s.asked);
  const [kind, setKind] = useState<RemoveChoice["kind"]>(given.archive ? "archive" : "move");
  const [to, setTo] = useState(() => (given.to && order.includes(given.to) && given.to !== spaceId ? given.to : defaultRemoveTarget(order, spaceId)));
  const choice: RemoveChoice = kind === "archive" ? { kind } : { kind, to };
  const ready = !busy && (threads === 0 || kind === "archive" || others.includes(to));
  const them = threads === 1 ? "the thread" : "the threads";
  const remove = () => {
    if (!ready) return;
    setBusy(true);
    // With no thread in it, the threads have nowhere to go: the default target is passed and moves nothing.
    void removeSpace(spaceId, threads === 0 ? { kind: "move", to: to || (others[0] ?? "") } : choice, asked).then((ok) => {
      setBusy(false);
      if (ok) finishRemoveSpaceDialog(asked);
    });
  };
  return (
    <>
      <DialogBody>
        <DialogDescription data-testid="remove-space-summary">{removeSpaceSummary(tabs, threads)}</DialogDescription>
        {threads > 0 && (
          <RadioGroup
            value={kind}
            onValueChange={(v) => {
              setKind(v === "archive" ? "archive" : "move");
            }}
            aria-label="What happens to its threads"
            className="gap-2.5"
            data-testid="remove-space-choice"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="move" id="remove-space-move" data-testid="remove-space-move" />
              <label htmlFor="remove-space-move" className="text-body-sm">
                Move {them} to
              </label>
            </div>
            <Select
              value={to}
              onValueChange={(v) => {
                setTo(v);
                setKind("move");
              }}
            >
              <SelectTrigger className="w-full" aria-label={`The space ${them} move to`} data-testid="remove-space-target">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {others.map((id) => (
                  <SelectItem key={id} value={id} data-testid="remove-space-target-item">
                    {spaces[id]?.name ?? id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="archive" id="remove-space-archive" data-testid="remove-space-archive" />
              <label htmlFor="remove-space-archive" className="text-body-sm">
                Archive {them}
              </label>
            </div>
          </RadioGroup>
        )}
      </DialogBody>
      <DialogButtons>
        <DialogButton onClick={closeRemoveSpaceDialog}>Cancel</DialogButton>
        <DialogButton main destructive disabled={!ready} onClick={remove} data-testid="remove-space-submit">
          Remove space
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * Removing a space: its tabs and panes are dropped and its unlinked terminals end; its threads
 * move to another space, picked here (they appear in that sidebar, nothing opens), or are all
 * archived. The last space cannot be removed, so the dialog is never asked for it. One
 * space.remove with --to or --archive.
 */
export function RemoveSpaceDialog() {
  const spaceId = useRemoveSpaceDialogStore((s) => s.spaceId);
  const seq = useRemoveSpaceDialogStore((s) => s.seq);
  // Its name until the dialog has gone: the space is removed before the dialog closes.
  const live = useLayoutStore((s) => s.spaces[spaceId]?.name ?? "");
  const name = useDrawnValue(live, live === "");
  // Opened from a menu or the palette, not a trigger: closing hands the keyboard back (shell/keyboardReturn.ts).
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  return (
    <Dialog
      open={spaceId !== ""}
      onOpenChange={(open) => {
        if (!open) closeRemoveSpaceDialog();
      }}
    >
      <DialogContent width={448} data-testid="remove-space-dialog" data-space-id={spaceId} onOpenAutoFocus={remember} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="break-words">Remove the space “{name}”?</DialogTitle>
        </DialogHeader>
        {spaceId && <Body key={seq} spaceId={spaceId} />}
      </DialogContent>
    </Dialog>
  );
}
