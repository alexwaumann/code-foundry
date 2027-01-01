import { useCallback, useId, useState } from "react";
import { notify } from "@/lib/notify";
import { errorMessage } from "@/api/stream";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { projectNameError, type PublishOwnerView } from "@/lib/publish";
import { beginPublish, closePublishDialog, finishPublish, publishProject, usePublishDialogStore } from "@/stores/publish";
import { useProjectsStore } from "@/stores/projects";
import { PublishPicker } from "./PublishPicker";
import { usePublishOwners, type PublishChoice } from "./usePublishOwners";

/**
 * The body of the publish dialog for one project: the GitHub name (the project's by default),
 * then owner and who can see it, as in Add project's New tab, then project.publish. A refusal
 * shows gh's words above the buttons and keeps everything as it was, so another choice can be
 * tried.
 */
function PublishBody({ projectId, seq }: { projectId: string; seq: number }) {
  const project = useProjectsStore((s) => s.byId[projectId]?.name ?? "");
  // The body is keyed by the opening, so what the call gave is read once.
  const [given] = useState(() => usePublishDialogStore.getState().given);
  const [name, setName] = useState(given.name ?? project);
  const nameId = useId();
  const [choice, setChoice] = useState<PublishChoice>({ owner: given.owner ?? "", visibility: given.visibility ?? null, picked: given.visibility !== undefined });
  const busy = usePublishDialogStore((s) => s.busy);
  const [error, setError] = useState<string | null>(null);
  const owners = usePublishOwners(
    true,
    useCallback((first: PublishChoice, list: PublishOwnerView[]) => {
      setChoice((cur) => (cur.owner && list.some((o) => o.login === cur.owner) ? cur : first));
    }, []),
  );
  const nameError = name === "" ? null : projectNameError(name);
  const ready = choice.owner !== "" && choice.visibility !== null && !nameError && !busy;

  const submit = async () => {
    if (!ready || !choice.visibility || !beginPublish(seq)) return;
    setError(null);
    try {
      const msg = await publishProject({ projectId, owner: choice.owner, name, visibility: choice.visibility, asked: usePublishDialogStore.getState().asked });
      if (!finishPublish(seq, true)) return;
      notify({ level: "success", title: `Published ${project}`, ...(msg ? { description: msg } : {}) });
    } catch (err) {
      if (finishPublish(seq, false)) setError(errorMessage(err));
    }
  };

  const notice = nameError ?? error;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Publish to GitHub</DialogTitle>
        <DialogSubtitle>
          <span data-testid="publish-project">
            {project}
          </span>
          <span>Adds it as origin and pushes</span>
        </DialogSubtitle>
        <DialogDescription className="sr-only">Pick the name, the owner and who can see the new GitHub repository.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="grid gap-1.5">
          <Label htmlFor={nameId} className="text-label">
            Name
          </Label>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            disabled={busy}
            placeholder={project}
            aria-invalid={nameError ? true : undefined}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            data-testid="publish-name"
          />
        </div>
        <PublishPicker owners={owners} value={choice} onChange={setChoice} disabled={busy} />
      </DialogBody>
      {notice && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid={nameError ? "publish-name-error" : "publish-error"}>
          {notice}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy} onClick={closePublishDialog}>
          Cancel
        </DialogButton>
        <DialogButton main disabled={!ready && !busy} pending={busy} pendingLabel="Publishing…" onClick={() => void submit()} data-testid="publish-submit">
          Publish
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/** Publish to GitHub (project.publish's presenter; the project page's button, the index row's link and the project menus open it too). */
export function PublishDialog() {
  const open = usePublishDialogStore((s) => s.open);
  const projectId = usePublishDialogStore((s) => s.projectId);
  const seq = usePublishDialogStore((s) => s.seq);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) closePublishDialog();
      }}
    >
      <DialogContent data-testid="publish-dialog" data-project={projectId}>
        {open && <PublishBody key={seq} projectId={projectId} seq={seq} />}
      </DialogContent>
    </Dialog>
  );
}
