import { useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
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
import { workspaceNameError } from "@/lib/workspaceCard";
import { useProjectsStore } from "@/stores/projects";
import { saveThreadAsWorkspace } from "@/stores/saveWorkspace";
import { closeNewWorkspaceDialog, createWorkspace, useNewWorkspaceDialogStore } from "@/stores/workspaceActions";
import { useThreadsStore } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";

/** One registered project as a checkbox row. */
function ProjectOption({ projectId, checked, disabled, onChange }: { projectId: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const name = useProjectsStore((s) => s.byId[projectId]?.name ?? projectId);
  const id = useId();
  return (
    <div className="flex h-7 items-center gap-2 rounded-md px-2 hover:bg-cf-control-hover" data-testid="new-workspace-project" data-project={projectId}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => {
          onChange(v === true);
        }}
      />
      <Label htmlFor={id} className="min-w-0 flex-1 truncate text-body">
        {name}
      </Label>
    </div>
  );
}

/** Whether `a` and `b` hold the same ids. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The dialog's body: a name and the projects (at least one), then workspace.new. Opened for a thread
 * (Save as workspace), its projects are picked and the name is left to the user; when the projects
 * are still the thread's own, the thread follows the new workspace. A refusal shows the daemon's words.
 */
function NewWorkspaceBody() {
  const projects = useProjectsStore(useShallow((s) => [...s.order]));
  const names = useWorkspacesStore(useShallow((s) => s.order.map((id) => s.byId[id]?.name ?? "")));
  // The body is keyed by the opening, so what the call gave is read once.
  const [opened] = useState(() => useNewWorkspaceDialogStore.getState());
  const threadSet = useThreadsStore(useShallow((s) => (opened.threadId ? (s.byId[opened.threadId]?.projectIds ?? []) : [])));
  const [name, setName] = useState(opened.name);
  const [picked, setPicked] = useState<readonly string[]>(opened.projectIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameId = useId();
  const nameError = name.trim() === "" ? "" : workspaceNameError(name, names);
  const ready = name.trim() !== "" && !nameError && picked.length > 0 && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    const err =
      opened.threadId && sameSet(picked, threadSet)
        ? ((await saveThreadAsWorkspace(opened.threadId, name)) ?? "")
        : // In the page order (by name): the daemon makes the first one given the default primary.
          await createWorkspace(name, projects.filter((p) => picked.includes(p)));
    if (err) {
      setError(err === "cancelled" ? "" : err);
      setBusy(false);
      return;
    }
    closeNewWorkspaceDialog();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>New workspace</DialogTitle>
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
            value={name}
            disabled={busy}
            placeholder="Platform"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={nameError ? true : undefined}
            data-testid="new-workspace-name"
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <span className="text-label">Projects</span>
          {projects.length === 0 ? (
            <p className="text-caption">No projects added yet: add one first.</p>
          ) : (
            <div className="flex max-h-60 flex-col overflow-y-auto rounded-lg border p-1" data-testid="new-workspace-projects">
              {projects.map((p) => (
                <ProjectOption
                  key={p}
                  projectId={p}
                  checked={picked.includes(p)}
                  disabled={busy}
                  onChange={(on) => {
                    setPicked((cur) => (on ? [...cur, p] : cur.filter((x) => x !== p)));
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </DialogBody>
      {(nameError || error) && (
        <DialogNotice tone="error" data-testid={nameError ? "new-workspace-name-error" : "new-workspace-error"}>
          {nameError || error}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy} onClick={closeNewWorkspaceDialog}>
          Cancel
        </DialogButton>
        <DialogButton main disabled={!ready && !busy} pending={busy} pendingLabel="Creating…" data-testid="new-workspace-submit" onClick={() => void submit()}>
          Create workspace
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * New workspace: workspace.new's presenter (the Projects page's button, the palette, a caller's ask),
 * and Save as workspace from a thread, which opens it with the thread's projects picked.
 */
export function NewWorkspaceDialog() {
  const open = useNewWorkspaceDialogStore((s) => s.open);
  const seq = useNewWorkspaceDialogStore((s) => s.seq);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) closeNewWorkspaceDialog();
      }}
    >
      <DialogContent data-testid="new-workspace-dialog">
        {open && <NewWorkspaceBody key={seq} />}
      </DialogContent>
    </Dialog>
  );
}
