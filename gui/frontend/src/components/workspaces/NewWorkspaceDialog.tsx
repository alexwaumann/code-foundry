import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Checkbox } from "@/components/ui/checkbox";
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
import { DialogRootContext } from "@/lib/dialogFrame";
import { notify } from "@/lib/notify";
import type { DialogRenderProps } from "@/lib/openDialog";
import { workspaceNameError } from "@/lib/workspaceCard";
import type { AskedAnswer } from "@/stores/askedOpenDialog";
import { useProjectsStore } from "@/stores/projects";
import { saveThreadAsWorkspace } from "@/stores/saveWorkspace";
import { createWorkspace } from "@/stores/workspaceActions";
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

export interface NewWorkspaceProps {
  /** What the call gave: the name, and the projects by id. */
  name: string;
  projectIds: readonly string[];
  /** The thread whose projects it saves (Save as workspace), "" for a new one. */
  threadId: string;
  /** The caller's ask that waits for it (stores/askedOpenDialog.ts), which its run answers; null for none. */
  asked: AskedAnswer | null;
}

/** Whether `a` and `b` hold the same ids. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The dialog's body: a name and the projects (at least one), then workspace.new. Opened for a thread
 * (Save as workspace), its projects are picked and the name is left to the user; when the projects
 * are still the thread's own, the thread follows the new workspace. A refusal shows the daemon's words.
 * Closed while it creates, the run goes on: a caller that waits hears how it ended, and a refusal
 * that nothing shows any more is toasted.
 */
function NewWorkspaceBody({ opened, onDone, onCancel }: { opened: NewWorkspaceProps; onDone: () => void; onCancel: () => void }) {
  const projects = useProjectsStore(useShallow((s) => [...s.order]));
  const names = useWorkspacesStore(useShallow((s) => s.order.map((id) => s.byId[id]?.name ?? "")));
  const threadSet = useThreadsStore(useShallow((s) => (opened.threadId ? (s.byId[opened.threadId]?.projectIds ?? []) : [])));
  const [name, setName] = useState(opened.name);
  const [picked, setPicked] = useState<readonly string[]>(opened.projectIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameId = useId();
  const nameError = name.trim() === "" ? "" : workspaceNameError(name, names);
  const ready = name.trim() !== "" && !nameError && picked.length > 0 && !busy;
  // Whether it still shows: false from the moment it has its result, not only once it has gone.
  const open = useContext(DialogRootContext)?.open ?? false;
  const shown = useRef(open);
  useLayoutEffect(() => {
    shown.current = open;
  }, [open]);
  useEffect(
    () => () => {
      shown.current = false;
    },
    [],
  );
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    const { asked } = opened;
    // Its end answers the caller, also once the dialog has closed.
    asked?.hold(true);
    const err =
      opened.threadId && sameSet(picked, threadSet)
        ? ((await saveThreadAsWorkspace(opened.threadId, name)) ?? "")
        : // In the page order (by name): the daemon makes the first one given the default primary.
          await createWorkspace(name, projects.filter((p) => picked.includes(p)), asked?.args);
    asked?.hold(false);
    if (!err) {
      // The run was the answer of a caller that waits (asked.args): closing after it says nothing.
      asked?.done();
      if (shown.current) onDone();
      return;
    }
    if (shown.current) {
      // It stays, with why; a close then declines.
      setError(err === "cancelled" ? "" : err);
      setBusy(false);
      return;
    }
    // Closed while it ran: nothing shows the refusal now but the toast, and the caller hears it.
    if (err === "cancelled") {
      asked?.answer("declined");
      return;
    }
    asked?.answer("refused", err);
    notify({ level: "error", title: "Could not create the workspace", description: err });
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
        <DialogButton disabled={busy} onClick={onCancel}>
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
 * New workspace, as openDialog draws it (components/workspaces/openNewWorkspace.ts): workspace.new's
 * presenter (the Projects page's button, the palette, a caller's ask), and Save as workspace from a
 * thread, which opens it with the thread's projects picked.
 */
export function NewWorkspaceDialog({ props, resolve, cancel }: DialogRenderProps<NewWorkspaceProps, void>) {
  return (
    <DialogContent data-testid="new-workspace-dialog">
      <NewWorkspaceBody opened={props} onDone={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
