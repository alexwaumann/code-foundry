import { useState } from "react";
import { ACTION_ICONS } from "@/api/actions";
import {
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogStep,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { draftOf, draftProblem, NEW_ACTION_DRAFT, type ActionDraft } from "@/lib/actions";
import { useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { deleteAction, saveAction } from "@/stores/actionActions";
import { useActionsStore } from "@/stores/actions";
import { runAsked, type AskedAnswer } from "@/stores/askedOpenDialog";
import { useProjectsStore } from "@/stores/projects";
import { ACTION_ICON, ACTION_ICON_LABEL } from "./actionIcons";

/**
 * What a call of action.add or action.edit with ask gave, which the editor starts with. The
 * editor does not show the mode (it makes terminal runs), and saves the one given as it is.
 */
export type GivenAction = Partial<ActionDraft> & { mode?: string };

export type ActionEditorTarget = (
  /** A new action for project `projectId`; `from` words the description (a thread's header or the Projects page). */
  | { mode: "new"; projectId: string; from: "thread" | "projects" }
  /** An existing action. */
  | { mode: "edit"; actionId: string; projectId: string; from: "thread" | "projects" }
) & { given?: GivenAction };

/** What the editor is opened with (./openActionDialog.ts): what it edits, and the caller's ask that waits for it. */
export interface ActionEditorProps {
  target: ActionEditorTarget;
  asked: AskedAnswer | null;
}

/** The six icon tiles (T3's look, in a row); one is picked, one tab stop, arrows move it. */
function IconTiles({ value, onChange, disabled }: { value: ActionDraft["icon"]; onChange: (v: ActionDraft["icon"]) => void; disabled?: boolean }) {
  return (
    <RadioGroup
      aria-label="Icon"
      className="grid-cols-6 gap-2"
      value={value}
      disabled={disabled}
      onValueChange={(v) => {
        const icon = ACTION_ICONS.find((n) => n === v);
        if (icon) onChange(icon);
      }}
      data-testid="action-icons"
    >
      {ACTION_ICONS.map((name) => {
        const Icon = ACTION_ICON[name];
        return (
          <RadioGroupChoice key={name} value={name} variant="tile" data-icon={name} data-testid="action-icon">
            <Icon aria-hidden />
            {ACTION_ICON_LABEL[name]}
          </RadioGroupChoice>
        );
      })}
    </RadioGroup>
  );
}

/** The fields of the draft that a caller's ask gave (not its mode, which the form does not show). */
function draftGiven(given: GivenAction | undefined): Partial<ActionDraft> {
  if (!given) return {};
  const { mode: _mode, ...draft } = given;
  return draft;
}

/**
 * The editor for one target, in two steps of the same dialog. The form: Name, Icon, Command (mono,
 * run in the checkout's root), the "Run it when a worktree is created" switch, and Cancel / Save;
 * editing adds "Delete…" at the left, which goes to the second step: "Delete “X”?", what it ends,
 * and Back / Delete. Save and Delete go through action.add / action.edit / action.remove; the
 * daemon's refusal shows above the buttons and the form stays as it was.
 */
function ActionForm({ target, asked, onSaved, onCancel }: ActionEditorProps & { onSaved: () => void; onCancel: () => void }) {
  const project = useProjectsStore((s) => s.byId[target.projectId]?.name ?? target.projectId);
  const existing = useActionsStore((s) => (target.mode === "edit" ? s.byId[target.actionId] : undefined));
  // What a caller's ask gave goes over the action as it is.
  const [draft, setDraft] = useState<ActionDraft>(() => ({ ...(existing ? draftOf(existing) : NEW_ACTION_DRAFT), ...draftGiven(target.given) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useDialogShown();
  const [deleting, setDeleting] = useState(false);
  // A Delete in flight: the action's removal event usually comes before action.remove
  // answers, and must not read as "deleted meanwhile" for the moment the dialog stays.
  const [removing, setRemoving] = useState(false);
  const problem = draftProblem(draft);
  const gone = target.mode === "edit" && !existing && !removing;
  const nameError = error !== null && /\bname/i.test(error);
  const commandError = error !== null && !nameError && /\bcommand/i.test(error);

  // The line goes, and a caller's close no longer answers with the save's refusal (runAsked sets it).
  const clearError = () => {
    setError(null);
    asked?.showing(null);
  };

  // An edit makes the last refusal stale (it was about the draft as it was): the line and
  // the field's red state go until the next Save.
  const set = <K extends keyof ActionDraft>(k: K, v: ActionDraft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    clearError();
  };

  const save = async () => {
    if (problem !== null || busy || gone) return;
    setBusy(true);
    setError(null);
    const to = target.mode === "edit" ? { projectId: target.projectId, actionId: target.actionId } : { projectId: target.projectId };
    // Its end answers the caller, also once the dialog has closed; a refusal that nothing shows then is toasted.
    const end = await runAsked(asked, (args) => saveAction(to, draft, args, target.given?.mode), { shows: shown, failed: "Could not save the action" });
    if (!shown()) return;
    setBusy(false);
    if (end.ok) onSaved();
    else setError(end.refusal);
  };

  const remove = async () => {
    if (target.mode !== "edit" || busy) return;
    setBusy(true);
    setRemoving(true);
    clearError();
    const err = await deleteAction(target.actionId, target.projectId);
    setBusy(false);
    // Deleted, it has nothing to give a caller that waits for a save: it closes as Cancel does (declined).
    if (err === null) onCancel();
    else {
      setRemoving(false);
      setDeleting(false);
      setError(err);
    }
  };

  const name = existing?.name ?? draft.name;
  const runsOnCreate = existing?.onWorktreeCreate ?? draft.onWorktreeCreate;
  // Each step has its own line above its buttons: a refusal of Save, or of Delete.
  const notice = (step: string) =>
    (gone || error !== null) && (
      <DialogNotice tone="error" data-testid={step}>
        {gone ? "This action was deleted." : error}
      </DialogNotice>
    );
  return (
    <>
      <DialogStep shown={!deleting} data-testid="action-form">
        <DialogHeader>
          <DialogTitle>{target.mode === "edit" ? "Edit action" : "New action"}</DialogTitle>
          <DialogSubtitle>
            <DialogDescription>
              For every thread in <span className="text-cf-text">{project}</span>
            </DialogDescription>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-1.5">
            <Label htmlFor="action-name" className="text-label">
              Name
            </Label>
            <Input
              id="action-name"
              value={draft.name}
              onChange={(e) => {
                set("name", e.target.value);
              }}
              disabled={busy}
              placeholder="Test"
              maxLength={64}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={nameError || undefined}
              data-testid="action-name"
            />
          </div>
          <div className="grid gap-1.5">
            <span className="text-label" id="action-icon-label">
              Icon
            </span>
            <IconTiles
              value={draft.icon}
              disabled={busy}
              onChange={(v) => {
                set("icon", v);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="action-command" className="text-label">
              Command
            </Label>
            <Textarea
              id="action-command"
              value={draft.command}
              onChange={(e) => {
                set("command", e.target.value);
              }}
              disabled={busy}
              rows={3}
              placeholder="go test ./..."
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-invalid={commandError || undefined}
              aria-describedby="action-command-help"
              data-testid="action-command"
              className="min-h-[72px] resize-y py-1.5 text-body-sm font-mono whitespace-pre"
            />
            <span id="action-command-help" className="text-caption">
              Runs in the checkout's root, line by line.
            </span>
          </div>
          <label className="flex items-center gap-3 text-body">
            <span className="min-w-0 flex-1">
              Run it when a worktree is created
              <small className="mt-px block text-caption">In the background. You are told if it fails.</small>
            </span>
            <Switch
              checked={draft.onWorktreeCreate}
              disabled={busy}
              aria-label="Run it when a worktree is created"
              data-testid="action-on-create"
              onCheckedChange={(v) => {
                set("onWorktreeCreate", v);
              }}
            />
          </label>
        </DialogBody>
        {notice("action-error")}
        <DialogButtons
          start={
            target.mode === "edit" &&
            !gone && (
              <DialogButton
                destructive
                disabled={busy}
                data-testid="action-delete"
                onClick={() => {
                  clearError();
                  setDeleting(true);
                }}
              >
                Delete…
              </DialogButton>
            )
          }
        >
          <DialogButton disabled={busy} data-testid="action-cancel" onClick={onCancel}>
            Cancel
          </DialogButton>
          <DialogButton main disabled={problem !== null || busy || gone} data-testid="action-save" onClick={() => void save()}>
            Save
          </DialogButton>
        </DialogButtons>
      </DialogStep>
      {target.mode === "edit" && (
        <DialogStep
          shown={deleting}
          onBack={() => {
            setDeleting(false);
          }}
          data-testid="action-delete-confirm"
        >
          <DialogHeader>
            <DialogTitle>Delete “{name}”?</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogDescription>
              It is gone for every thread in {project}
              {runsOnCreate ? ", and no longer runs when a worktree is created." : "."}
            </DialogDescription>
          </DialogBody>
          {notice("action-delete-error")}
          <DialogButtons>
            <DialogButton
              disabled={busy}
              data-testid="action-delete-back"
              onClick={() => {
                setDeleting(false);
              }}
            >
              Back
            </DialogButton>
            <DialogButton main destructive disabled={busy} data-testid="action-delete-yes" onClick={() => void remove()}>
              Delete
            </DialogButton>
          </DialogButtons>
        </DialogStep>
      )}
    </>
  );
}

/**
 * The action editor (ActionEditor, ./openActionDialog.ts): New action (a header menu, a Projects row
 * or project menu) or Edit action (a pencil). A caller's ask hears its Save, else declined.
 */
export function ActionEditorDialog({ props, resolve, cancel }: DialogRenderProps<ActionEditorProps, void>) {
  return (
    <DialogContent width="md" data-testid="action-dialog" data-mode={props.target.mode}>
      <ActionForm {...props} onSaved={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
