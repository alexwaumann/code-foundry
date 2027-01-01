import { useState } from "react";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDrawnValue } from "@/lib/dialogDrawn";
import { useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { removeSpace } from "@/shell/spaceActions";
import { defaultRemoveTarget, removeSpaceSummary, threadsOfSpace, type RemoveChoice } from "@/shell/spaces";
import { runAsked, useClosesWhenGone, type AskedAnswer } from "@/stores/askedOpenDialog";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore, type ThreadsData } from "@/stores/threads";

/** The user's own threads that are not archived (space.remove moves or archives these), joined for a narrow selector. */
function ownThreads(s: ThreadsData): string {
  return s.order.filter((id) => {
    const t = s.byId[id];
    return t !== undefined && !t.createdBy && t.archivedAtMs === null;
  }).join("\n");
}

/** What a call of space.remove with ask gave the dialog for the space's threads: where they move, or archive. */
export interface RemoveSpaceGiven {
  to?: string;
  archive?: boolean;
}

/** What the dialog is opened with: the space, what the call gave, and the caller's ask that waits for it. */
export interface RemoveSpaceProps {
  spaceId: string;
  given: RemoveSpaceGiven;
  asked: AskedAnswer | null;
}

/** The question's body: what closes, and what happens to the threads. */
function Body({ spaceId, given, asked, onDone, onCancel }: RemoveSpaceProps & { onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = useDialogShown();
  // Removing changes all of these at once: the question stays as it was asked until it has gone.
  const order = useDrawnValue(useLayoutStore((s) => s.spaceOrder), busy);
  const spaces = useDrawnValue(useLayoutStore((s) => s.spaces), busy);
  const tabs = useDrawnValue(useLayoutStore((s) => Object.values(s.panes).reduce((n, p) => (p.spaceId === spaceId ? n + p.tabIds.length : n), 0)), busy);
  const own = useThreadsStore(ownThreads);
  const threads = useDrawnValue(useLayoutStore((s) => threadsOfSpace(own ? own.split("\n") : [], spaceId, s).length), busy);
  const others = order.filter((id) => id !== spaceId);
  // A caller's ask may say where the threads go, or to archive them (./openRemoveSpace.ts).
  const [kind, setKind] = useState<RemoveChoice["kind"]>(given.archive ? "archive" : "move");
  const [to, setTo] = useState(() => (given.to && order.includes(given.to) && given.to !== spaceId ? given.to : defaultRemoveTarget(order, spaceId)));
  useClosesWhenGone(useLayoutStore((s) => spaceId in s.spaces), busy, asked, "the space was removed while its dialog was open", onCancel);
  const choice: RemoveChoice = kind === "archive" ? { kind } : { kind, to };
  const ready = !busy && (threads === 0 || kind === "archive" || others.includes(to));
  const them = threads === 1 ? "the thread" : "the threads";
  // An edit of what the run sends makes its refusal stale: the line goes, and a close no longer answers with it.
  const edited = () => {
    setError("");
    asked?.showing(null);
  };
  const remove = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    // With no thread in it, the threads have nowhere to go: the default target is passed and moves nothing.
    // Its end answers the caller, also once the dialog has closed; a refusal that nothing shows then is toasted.
    const end = await runAsked(asked, (args) => removeSpace(spaceId, threads === 0 ? { kind: "move", to: to || (others[0] ?? "") } : choice, args), {
      shows: shown,
      failed: "Could not remove the space",
    });
    if (!shown()) return;
    if (end.ok) {
      onDone();
      return;
    }
    setError(end.refusal ?? "");
    setBusy(false);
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
              edited();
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
                edited();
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
      {error && (
        <DialogNotice tone="error" data-testid="remove-space-error">
          {error}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton onClick={onCancel}>Cancel</DialogButton>
        <DialogButton main destructive disabled={!ready} onClick={() => void remove()} data-testid="remove-space-submit">
          Remove space
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * Removing a space (RemoveSpace, ./openRemoveSpace.ts): its tabs and panes are dropped and its
 * unlinked terminals end; its threads move to another space, picked here (they appear in that
 * sidebar, nothing opens), or are all archived. The last space cannot be removed, so the dialog is
 * never asked for it. One space.remove with --to or --archive, which the dialog runs itself; it adds
 * no user action of its own. A caller's ask hears that run's result, also once the user has closed
 * it meanwhile, else declined. A refusal shows in it while it shows, else in a toast.
 */
export function RemoveSpaceDialog({ props, resolve, cancel }: DialogRenderProps<RemoveSpaceProps, void>) {
  const { spaceId } = props;
  // Its name until the dialog has gone: the space is removed before the dialog closes.
  const live = useLayoutStore((s) => s.spaces[spaceId]?.name ?? "");
  const name = useDrawnValue(live, live === "");
  return (
    <DialogContent data-testid="remove-space-dialog" data-space-id={spaceId}>
      <DialogHeader>
        <DialogTitle className="break-words">Remove the space “{name}”?</DialogTitle>
      </DialogHeader>
      <Body {...props} onDone={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
