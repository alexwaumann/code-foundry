import { useEffect, useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { WORKSPACE_PRIMARY } from "@/lib/projectSet";
import { workspaceNameError } from "@/lib/workspaceCard";
import { planWorkspaceEdit, type WorkspaceEdits } from "@/lib/workspaceEdit";
import { commandRun, runAsked, type AskedAnswer } from "@/stores/askedOpenDialog";
import { workspaceContext } from "@/stores/context";
import { useProjectsStore } from "@/stores/projects";
import { useWorkspacesStore } from "@/stores/workspaces";
import { ProjectOption } from "./ProjectOption";

export interface EditWorkspaceProps {
  workspaceId: string;
  /** What the call gave, as edits of the workspace (workspace.edit's params, by id). */
  given: WorkspaceEdits;
  /** The caller's ask that waits for it (stores/askedOpenDialog.ts), which its run answers; null for none. */
  asked: AskedAnswer | null;
}

const GONE = "the workspace was removed while its dialog was open";

function toggled(list: readonly string[], id: string, on: boolean): readonly string[] {
  return on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id);
}

/**
 * The dialog's body: the workspace's name, its projects and where new threads start, then one
 * workspace.edit with what the user changed. The edits are held against the workspace as it
 * stands, so a change made elsewhere while it is open shows here and is not sent back; a project
 * removed elsewhere drops out of the list. Taking a project out asks nothing: Save is the decision,
 * and its Undo toast brings it back. Unchecking the project new threads start in shows where the
 * daemon will start them instead, unless the user picks another.
 */
function EditWorkspaceBody({ opened, onDone, onCancel }: { opened: EditWorkspaceProps; onDone: () => void; onCancel: () => void }) {
  const { workspaceId, asked } = opened;
  const live = useWorkspacesStore((s) => s.byId[workspaceId]);
  // The workspace as last seen, so that its edits stay on screen once it went (the notice says so).
  const [kept, setKept] = useState(live);
  if (live && live !== kept) setKept(live);
  const w = live ?? kept;
  const gone = kept !== undefined && live === undefined;
  const others = useWorkspacesStore(useShallow((s) => s.order.filter((id) => id !== workspaceId).map((id) => s.byId[id]?.name ?? "")));
  const projects = useProjectsStore(useShallow((s) => [...s.order]));
  const names = useProjectsStore(useShallow((s) => Object.fromEntries(s.order.map((id) => [id, s.byId[id]?.name ?? id]))));
  const [edits, setEdits] = useState<WorkspaceEdits>(opened.given);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameId = useId();
  const startId = useId();
  const shown = useDialogShown();
  const plan = w ? planWorkspaceEdit(w, edits, projects) : null;
  const nameError = plan && edits.name !== null ? workspaceNameError(plan.name, others) : "";
  const ready = plan !== null && !gone && Object.keys(plan.args).length > 0 && !plan.blocked && !nameError && !busy;
  // An edit of what the run sends makes its refusal stale: the line goes, and a close no longer answers with it.
  const edit = (next: (e: WorkspaceEdits) => WorkspaceEdits) => {
    setEdits(next);
    setError("");
    asked?.showing(null);
  };
  // The workspace went while it showed: the caller hears that at once, not the user's no later. The
  // dialog stays, with the edits on screen and Save off, until the user closes it.
  useEffect(() => {
    if (gone && !busy && shown()) asked?.gone(GONE);
  }, [gone, busy, shown, asked]);
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    // Its end answers the caller, also once the dialog has closed; a refusal that nothing shows then is toasted.
    const end = await runAsked(asked, (args) => commandRun("workspace.edit", { workspace: workspaceId, ...plan.args, ...args }, { ctx: workspaceContext(workspaceId) }), {
      shows: shown,
      failed: "Could not save the workspace",
    });
    if (!shown()) return;
    if (end.ok) {
      onDone();
      return;
    }
    // It stays, with why; a close then declines.
    setError(end.refusal ?? "");
    setBusy(false);
  };
  const notice = gone ? "This workspace was removed." : nameError || error || plan?.blocked || "";
  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit workspace</DialogTitle>
        <DialogSubtitle>
          <DialogDescription>Projects you start threads in together, with shared instructions and skills. Your folders stay where they are.</DialogDescription>
        </DialogSubtitle>
      </DialogHeader>
      <DialogBody>
        <div className="grid gap-1.5">
          <Label htmlFor={nameId} className="text-label">
            Name
          </Label>
          <Input
            id={nameId}
            value={plan?.name ?? ""}
            disabled={busy || !live}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={nameError ? true : undefined}
            data-testid="edit-workspace-name"
            onChange={(e) => {
              const name = e.target.value;
              edit((cur) => ({ ...cur, name }));
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <span className="text-label">Projects</span>
          <div className="flex max-h-60 flex-col overflow-y-auto rounded-lg border p-1" data-testid="edit-workspace-projects">
            {projects.map((p) => (
              <ProjectOption
                key={p}
                projectId={p}
                testId="edit-workspace-project"
                checked={plan?.members.includes(p) ?? false}
                disabled={busy || !live}
                onChange={(on) => {
                  edit((cur) => ({ ...cur, added: toggled(cur.added, p, on), removed: toggled(cur.removed, p, !on) }));
                }}
              />
            ))}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={startId} className="text-label">
            New threads start in
          </Label>
          <Select
            value={plan?.start ?? WORKSPACE_PRIMARY}
            disabled={busy || !live}
            onValueChange={(start) => {
              edit((cur) => ({ ...cur, start }));
            }}
          >
            <SelectTrigger id={startId} className="w-full" data-testid="edit-workspace-start">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={WORKSPACE_PRIMARY} data-testid="edit-workspace-start-item">
                Workspace folder
              </SelectItem>
              {/* In the list's order, by name. */}
              {projects
                .filter((p) => plan?.members.includes(p))
                .map((p) => (
                  <SelectItem key={p} value={p} data-testid="edit-workspace-start-item">
                    {names[p]}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      </DialogBody>
      {notice && (
        <DialogNotice tone="error" data-testid="edit-workspace-error">
          {notice}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy} data-testid="edit-workspace-cancel" onClick={onCancel}>
          Cancel
        </DialogButton>
        <DialogButton main disabled={!ready && !busy} pending={busy} pendingLabel="Saving…" data-testid="edit-workspace-submit" onClick={() => void submit()}>
          Save
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * Edit workspace, as openDialog draws it (components/workspaces/openEditWorkspace.ts): workspace.edit's
 * presenter (the palette, for the workspace picked there) and a caller's workspace.edit with ask.
 */
export function EditWorkspaceDialog({ props, resolve, cancel }: DialogRenderProps<EditWorkspaceProps, void>) {
  return (
    <DialogContent data-testid="edit-workspace-dialog">
      <EditWorkspaceBody opened={props} onDone={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
