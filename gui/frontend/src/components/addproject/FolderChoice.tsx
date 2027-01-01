import { useId, useState } from "react";
import { DialogBody, DialogButton, DialogButtons, DialogNotice, DialogSubtitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { folderChoiceHeading, projectChoiceLine, workspaceChoiceLine } from "@/lib/folderChoice";
import { homeDisplay, HOME_PREFIX } from "@/palette/paths";
import { addFolderAsWorkspace, registerFolder, type FolderChoiceAsk } from "@/stores/addProject";
import { useAddProjectSession } from "./session";

type As = "workspace" | "project";

/**
 * The step after On this Mac for a folder that is no git repository but has git repositories
 * directly inside it: as a workspace of those repositories (workspace.new --root, the default) or
 * as one plain project. Back (or Escape) returns to the path as it was typed.
 */
export function FolderChoiceStep() {
  const ask = useAddProjectSession().folderChoice;
  // Mounted while it asks, so that each folder starts on the default.
  return ask ? <FolderChoice ask={ask} /> : null;
}

function FolderChoice({ ask }: { ask: FolderChoiceAsk }) {
  const session = useAddProjectSession();
  const [as, setAs] = useState<As>("workspace");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const shown = `${HOME_PREFIX}${homeDisplay(ask.typed).replace(/\/+$/, "")}`;

  const add = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const refusal = await session.adding(async () => {
      if (as === "workspace") {
        const w = await addFolderAsWorkspace(ask.typed);
        return { what: { workspace: w.id }, notice: { title: `Added workspace ${w.name}` } };
      }
      const project = await registerFolder(ask.typed);
      return { what: { project: project.id }, notice: { title: `Added ${project.name}` } };
    }, "Could not add the folder");
    if (refusal !== null) {
      setError(refusal);
      setBusy(false);
    }
  };

  const choices: { value: As; label: string; line: string }[] = [
    { value: "workspace", label: "As a workspace", line: workspaceChoiceLine(ask.repos) },
    { value: "project", label: "As one project", line: projectChoiceLine(ask.repos) },
  ];
  return (
    <div data-testid="add-project-choice" data-repos={ask.repos}>
      <DialogSubtitle className="mt-1" data-testid="add-project-choice-heading">
        <span>
          <span className="font-mono text-cf-text">{shown}</span> {folderChoiceHeading(ask.repos)}
        </span>
      </DialogSubtitle>
      <DialogBody>
        <RadioGroup
          value={as}
          onValueChange={(v) => {
            setAs(v === "project" ? "project" : "workspace");
            // The other choice makes the last Add's refusal stale: the line goes, and a close no longer answers with it.
            setError(null);
            session.refusalGone();
          }}
          disabled={busy}
          aria-label={`How to add ${shown}`}
          className="gap-3"
        >
          {choices.map((c) => (
            <div key={c.value} className="flex items-start gap-2.5">
              <RadioGroupItem
                value={c.value}
                id={`${id}-${c.value}`}
                className="mt-0.5"
                data-dialog-focus={c.value === "workspace" || undefined}
                data-testid={`add-project-as-${c.value}`}
              />
              <label htmlFor={`${id}-${c.value}`} className="grid gap-0.5">
                <span className="text-body">{c.label}</span>
                <span className="text-caption" data-testid={`add-project-as-${c.value}-line`}>
                  {c.line}
                </span>
              </label>
            </div>
          ))}
        </RadioGroup>
      </DialogBody>
      {error && (
        <DialogNotice tone="error" className="whitespace-pre-wrap" data-testid="add-project-choice-error">
          {error}
        </DialogNotice>
      )}
      <DialogButtons
        start={
          <DialogButton
            disabled={busy}
            onClick={() => {
              session.setFolderChoice(null);
            }}
            data-testid="add-project-choice-back"
          >
            Back
          </DialogButton>
        }
      >
        <DialogButton disabled={busy} onClick={session.close}>
          Cancel
        </DialogButton>
        <DialogButton main pending={busy} pendingLabel="Adding…" onClick={() => void add()} data-testid="add-project-choice-add">
          Add
        </DialogButton>
      </DialogButtons>
    </div>
  );
}
