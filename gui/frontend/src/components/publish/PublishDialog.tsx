import { useCallback, useId, useRef, useState } from "react";
import { notify } from "@/lib/notify";
import { errorMessage } from "@/api/stream";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { useBeforeClose, useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { projectNameError, type PublishOwnerView, type Visibility } from "@/lib/publish";
import { runAsked, useClosesWhenGone, type AskedAnswer, type AskedRun } from "@/stores/askedOpenDialog";
import { publishProject } from "@/stores/publish";
import { useProjectsStore } from "@/stores/projects";
import { PublishPicker } from "./PublishPicker";
import { usePublishOwners, type PublishChoice } from "./usePublishOwners";

/** What a call of project.publish with ask gave, which the dialog starts with. */
export interface GivenPublish {
  owner?: string;
  name?: string;
  visibility?: Visibility;
}

export interface PublishDialogProps {
  projectId: string;
  given: GivenPublish;
  /** The caller's ask that waits for it (stores/askedOpenDialog.ts), which its publish answers; null for none. */
  asked: AskedAnswer | null;
}

/**
 * The body of the publish dialog for one project: the GitHub name (the project's by default),
 * then owner and who can see it, as in Add project's New tab, then project.publish. A refusal
 * shows gh's words above the buttons and keeps everything as it was, so another choice can be
 * tried. While it publishes, nothing the user does closes it.
 */
function PublishBody({ projectId, given, asked, onDone, onCancel }: PublishDialogProps & { onDone: () => void; onCancel: () => void }) {
  const project = useProjectsStore((s) => s.byId[projectId]?.name ?? "");
  const [name, setName] = useState(given.name ?? project);
  const nameId = useId();
  const [choice, setChoice] = useState<PublishChoice>({ owner: given.owner ?? "", visibility: given.visibility ?? null, picked: given.visibility !== undefined });
  const [busy, setBusy] = useState(false);
  // Cancel, Escape, an outside click and a second press share the lock, even before the next render.
  const running = useRef(false);
  useBeforeClose(() => !running.current);
  const shown = useDialogShown();
  useClosesWhenGone(useProjectsStore((s) => projectId in s.byId), busy, asked, "the project was removed while its dialog was open", onCancel);
  const [error, setError] = useState<string | null>(null);
  const owners = usePublishOwners(
    true,
    useCallback((first: PublishChoice, list: PublishOwnerView[]) => {
      setChoice((cur) => (cur.owner && list.some((o) => o.login === cur.owner) ? cur : first));
    }, []),
  );
  const nameError = name === "" ? null : projectNameError(name);
  // An edit of what the run sends makes its refusal stale: the line goes, and a close no longer answers with it.
  const edited = () => {
    setError(null);
    asked?.showing(null);
  };
  const ready = choice.owner !== "" && choice.visibility !== null && !nameError && !busy;

  const submit = async () => {
    if (!ready || !choice.visibility || running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const { visibility } = choice;
    // The publish answers a caller that waits (asked.args). It cannot be closed while it runs, so a
    // refusal always shows in it.
    const end = await runAsked(
      asked,
      async (args): Promise<AskedRun<string>> => {
        try {
          return { ok: true, value: await publishProject({ projectId, owner: choice.owner, name, visibility, args: { ...args } }) };
        } catch (err) {
          return { ok: false, refusal: errorMessage(err) };
        }
      },
      { shows: shown, failed: `Could not publish ${project}` },
    );
    running.current = false;
    if (end.ok) {
      onDone();
      notify({ level: "success", title: `Published ${project}`, ...(end.value ? { description: end.value } : {}) });
      return;
    }
    setBusy(false);
    setError(end.refusal);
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
              edited();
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
        <PublishPicker
          owners={owners}
          value={choice}
          onChange={(c) => {
            setChoice(c);
            edited();
          }}
          disabled={busy}
        />
      </DialogBody>
      {notice && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid={nameError ? "publish-name-error" : "publish-error"}>
          {notice}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy} onClick={onCancel}>
          Cancel
        </DialogButton>
        <DialogButton main disabled={!ready && !busy} pending={busy} pendingLabel="Publishing…" onClick={() => void submit()} data-testid="publish-submit">
          Publish
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * Publish to GitHub, as openDialog draws it (components/publish/openPublishDialog.ts): project.publish's
 * presenter, the project page's button, the index row's link and the project menus.
 */
export function PublishDialog({ props, resolve, cancel }: DialogRenderProps<PublishDialogProps, void>) {
  return (
    <DialogContent data-testid="publish-dialog" data-project={props.projectId}>
      <PublishBody {...props} onDone={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
