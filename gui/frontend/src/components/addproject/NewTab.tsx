import { useCallback, useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "@/api/stream";
import { PublishPicker } from "@/components/publish/PublishPicker";
import { usePublishOwners, type PublishChoice } from "@/components/publish/usePublishOwners";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogBody, DialogButton, DialogButtons, DialogNotice } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { tildify } from "@/lib/path";
import { projectNameError, projectsDirFrom, type PublishOwnerView } from "@/lib/publish";
import { askedWork, closeAddProject, finishNewProject, setNewProjectStep, useAddProjectStore } from "@/stores/addProject";
import { createProject, publishProject } from "@/stores/publish";
import { useSettingsStore } from "@/stores/settings";

/**
 * New: a name (checked as it is typed, with the folder it becomes), Publish to GitHub with its
 * owner and who can see it, and Create. Create runs project.new, then project.publish when asked.
 * A refused publish keeps the project (it exists on this Mac) and goes to the dialog's next step,
 * which tries again, keeps it, or deletes its folder.
 */
export function NewTab({ active }: { active: boolean }) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [publish, setPublish] = useState(false);
  const nameId = useId();
  const publishId = useId();
  const [choice, setChoice] = useState<PublishChoice>({ owner: "", visibility: null });
  const seq = useAddProjectStore((s) => s.seq);
  const created = useAddProjectStore((s) => s.created);
  const busy = useAddProjectStore((s) => s.busy);
  const [createError, setCreateError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const projectsDir = useSettingsStore((s) => projectsDirFrom(s.snapshot?.path));
  const owners = usePublishOwners(
    publish,
    // Keep the current owner while the arriving list still has it; else the viewer.
    useCallback((first: PublishChoice, list: PublishOwnerView[]) => {
      setChoice((cur) => (cur.owner && list.some((o) => o.login === cur.owner) ? cur : first));
    }, []),
  );

  // Focus the name when the tab is shown (a click on the tab focuses the tab first).
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [active]);

  const nameError = projectNameError(name);
  const destination = `${tildify(projectsDir)}/${name || "<name>"}`;
  const canPublish = !publish || (choice.owner !== "" && choice.visibility !== null);

  const submit = async () => {
    setTouched(true);
    if (busy || (!created && nameError) || !canPublish) return;
    askedWork(true);
    // Written for this opening only: one that follows starts its own (setNewProjectStep).
    let project = created;
    if (!project) {
      setNewProjectStep(seq, { busy: "create" });
      setCreateError(null);
      try {
        project = await createProject(name);
        setNewProjectStep(seq, { created: project });
      } catch (err) {
        setCreateError(errorMessage(err));
        setNewProjectStep(seq, { busy: null });
        askedWork(false);
        return;
      }
    }
    if (!publish || !choice.visibility) {
      finishNewProject(seq, project);
      return;
    }
    setNewProjectStep(seq, { busy: "publish" });
    try {
      await publishProject({ projectId: project.id, owner: choice.owner, name: project.name, visibility: choice.visibility });
      finishNewProject(seq, project, `Published to ${choice.owner}/${project.name}.`);
    } catch (err) {
      setNewProjectStep(seq, { busy: null, refused: { error: errorMessage(err), owner: choice.owner, visibility: choice.visibility, name: project.name } });
      askedWork(false);
    }
  };

  const notice = createError ?? (touched || name !== "" ? nameError : null);
  const label = busy === "create" ? "Creating…" : busy === "publish" ? "Publishing…" : publish ? "Create and publish" : "Create project";
  return (
    <div data-testid="add-project-new" data-created={created?.id ?? ""}>
      <DialogBody className="mt-0">
        <div className="grid gap-1.5">
          <Label htmlFor={nameId} className="text-label">
            Name
          </Label>
          <Input
            id={nameId}
            ref={inputRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setCreateError(null);
            }}
            disabled={busy !== null}
            aria-invalid={notice ? true : undefined}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            data-testid="add-project-new-name"
          />
          <span className="truncate text-caption">
            Creates <span data-testid="add-project-new-dest">{destination}</span>
          </span>
        </div>
        <div className="flex w-fit items-center gap-2">
          <Checkbox
            id={publishId}
            checked={publish}
            disabled={busy !== null}
            onCheckedChange={(checked) => {
              setPublish(checked === true);
            }}
            data-testid="add-project-new-publish"
          />
          <Label htmlFor={publishId} className="text-body font-normal">
            Publish to GitHub
          </Label>
        </div>
        {publish && <PublishPicker owners={owners} value={choice} onChange={setChoice} disabled={busy !== null} />}
      </DialogBody>
      {notice && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid="add-project-new-error">
          {notice}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton disabled={busy !== null} onClick={closeAddProject} data-testid="add-project-new-cancel">
          Cancel
        </DialogButton>
        <DialogButton main disabled={busy !== null || name === "" || !canPublish} onClick={() => void submit()} data-testid="add-project-create">
          {label}
        </DialogButton>
      </DialogButtons>
    </div>
  );
}
