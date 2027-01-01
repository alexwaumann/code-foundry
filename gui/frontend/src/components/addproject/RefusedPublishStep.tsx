import { useCallback, useId, useState } from "react";
import { errorMessage } from "@/api/stream";
import { PublishPicker } from "@/components/publish/PublishPicker";
import { usePublishOwners, type PublishChoice } from "@/components/publish/usePublishOwners";
import { DialogBody, DialogButton, DialogButtons, DialogNotice } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tip } from "@/components/ui/tooltip";
import { splitPathTail, tildify } from "@/lib/path";
import { projectNameError, type PublishOwnerView } from "@/lib/publish";
import type { RefusedPublish } from "@/stores/addProject";
import type { CreatedProject } from "@/stores/publish";
import { publishProject } from "@/stores/publish";
import { useAddProjectSession } from "./session";

/**
 * The step after a publish that GitHub refused. The project is on this Mac: Publish tries again
 * with another name, owner or visibility, Keep it on this Mac (or Escape) keeps it as it is, and
 * Delete folder deletes it at once, with no question, as the folder holds only what the dialog
 * made. The daemon checks that, and a folder with anything else in it stays.
 */
export function RefusedPublishStep() {
  const { created, refused } = useAddProjectSession();
  // Mounted once the publish was refused, so that the step starts with what was tried.
  return created && refused ? <Refused project={created} refused={refused} /> : null;
}

/**
 * A path on a line of its own, cut in the middle when it does not fit: the folders before its
 * last name give way, and the name stays. The whole path is the tooltip then.
 */
function MiddlePath({ path, testId }: { path: string; testId: string }) {
  const { head, tail } = splitPathTail(path);
  return (
    <Tip label={path} whenTruncated align="start">
      <p className="flex min-w-0 font-mono text-caption text-cf-text" data-testid={testId}>
        <span className="min-w-0 truncate">{head}</span>
        <span className="max-w-full shrink-0 truncate">{tail}</span>
      </p>
    </Tip>
  );
}

function Refused({ project, refused }: { project: CreatedProject; refused: RefusedPublish }) {
  const session = useAddProjectSession();
  const { busy } = session;
  const [name, setName] = useState(refused.name);
  const nameId = useId();
  const [choice, setChoice] = useState<PublishChoice>({ owner: refused.owner, visibility: refused.visibility, picked: true });
  const [error, setError] = useState<{ text: string; of: "publish" | "delete" } | null>({ text: refused.error, of: "publish" });
  const owners = usePublishOwners(
    true,
    useCallback((first: PublishChoice, list: PublishOwnerView[]) => {
      setChoice((cur) => (cur.owner && list.some((o) => o.login === cur.owner) ? cur : first));
    }, []),
  );
  const nameError = name === "" ? null : projectNameError(name);
  // An edit of what Publish sends makes GitHub's refusal of it stale, and its line says only that
  // the project is not published. A folder that stays is still there whatever is typed.
  const edited = () => {
    setError((e) => (e?.of === "publish" ? null : e));
  };
  const ready = busy === null && choice.owner !== "" && choice.visibility !== null && !nameError;

  const publish = async () => {
    if (!ready || !choice.visibility) return;
    session.working(true);
    session.setStep({ busy: "publish" });
    try {
      await publishProject({ projectId: project.id, owner: choice.owner, name, visibility: choice.visibility });
      session.setStep({ busy: null });
      session.finishNew(project, `Published to ${choice.owner}/${name || project.name}.`);
    } catch (err) {
      session.setStep({ busy: null });
      setError({ text: errorMessage(err), of: "publish" });
      session.working(false);
    }
  };

  const remove = async () => {
    if (busy !== null) return;
    try {
      await session.deleteCreated(project);
    } catch (err) {
      setError({ text: errorMessage(err), of: "delete" });
    }
  };

  const notice = nameError ?? (error === null ? null : error.of === "delete" ? `The folder stays: ${error.text}` : `Not published: ${error.text}`);
  return (
    <div data-testid="add-project-refused">
      <DialogBody>
        <div className="grid gap-0.5">
          <p className="text-caption">The project is on this Mac:</p>
          <MiddlePath path={tildify(project.path)} testId="add-project-refused-path" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={nameId} className="text-label">
            Name on GitHub
          </Label>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              edited();
            }}
            disabled={busy !== null}
            placeholder={project.name}
            aria-invalid={nameError ? true : undefined}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            data-testid="add-project-refused-name"
          />
        </div>
        <PublishPicker
          owners={owners}
          value={choice}
          onChange={(c) => {
            setChoice(c);
            edited();
          }}
          disabled={busy !== null}
        />
      </DialogBody>
      {notice === null ? (
        // In the refusal's place, so that nothing moves as it goes.
        <p className="mt-4 text-caption break-words" data-testid="add-project-unpublished">
          Not published.
        </p>
      ) : (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid={error?.of === "delete" && !nameError ? "add-project-delete-error" : "publish-error"}>
          {notice}
        </DialogNotice>
      )}
      <DialogButtons
        start={
          <DialogButton destructive disabled={busy === "publish"} pending={busy === "delete"} pendingLabel="Deleting…" onClick={() => void remove()} data-testid="add-project-delete-folder">
            Delete folder
          </DialogButton>
        }
      >
        <DialogButton
          disabled={busy !== null}
          onClick={() => {
            session.finishNew(project);
          }}
          data-testid="add-project-keep-local"
        >
          Keep it on this Mac
        </DialogButton>
        <DialogButton main disabled={!ready && busy !== "publish"} pending={busy === "publish"} pendingLabel="Publishing…" onClick={() => void publish()} data-testid="add-project-republish">
          Publish
        </DialogButton>
      </DialogButtons>
    </div>
  );
}
