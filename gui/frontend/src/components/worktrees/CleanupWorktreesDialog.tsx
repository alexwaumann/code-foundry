import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { previewCleanup, type CleanupRowView } from "@/api/project";
import { cleanupWords } from "@/lib/cleanup";
import type { DialogRenderProps } from "@/lib/openDialog";
import { useProjectsStore } from "@/stores/projects";
import { createResource, useResource } from "@/stores/resource";

/** The daemon's dry run of a project's cleanup (worktree.cleanable), while a dialog shows rows without their kind. */
const cleanable = createResource((project, signal) => previewCleanup(project, undefined, signal), { maxIdle: 0 });

/** Why it may go, as a word: "Merged", "Squash-merged", "No commits". */
function kindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function Row({ row, picked, onToggle }: { row: CleanupRowView; picked: boolean; onToggle: (path: string) => void }) {
  const id = `cleanup-pick-${row.path}`;
  return (
    <li className="flex h-8 items-center gap-2.5 px-2" data-testid="cleanup-row" data-path={row.path} data-picked={picked || undefined}>
      <Checkbox
        id={id}
        checked={picked}
        data-testid="cleanup-pick"
        onCheckedChange={() => {
          onToggle(row.path);
        }}
      />
      <Tip label={row.branch} whenTruncated align="start">
        <label htmlFor={id} className="min-w-0 flex-1 cursor-default truncate text-code" data-testid="cleanup-branch">
          {row.branch}
        </label>
      </Tip>
      {row.kind && (
        <span className="shrink-0 text-body-sm text-cf-text-muted" data-testid="cleanup-kind">
          {kindLabel(row.kind)}
        </span>
      )}
    </li>
  );
}

/** The project and the worktrees that would go: from its dry run, or a caller's picks (their kind then comes from a dry run here). */
export interface CleanupWorktreesProps {
  project: string;
  rows: readonly CleanupRowView[];
}

/**
 * worktree.cleanup's question (CleanUpWorktrees, ./openCleanupWorktrees.tsx): the project and where
 * the work already is under the title, a ticked row per worktree that would go (branch, and why in a
 * word), and that the branches stay. The user unticks what should stay; Remove answers with the ones
 * ticked. It opens only with something to remove. No button has the keyboard: ⌘Enter or a click
 * removes, Escape cancels.
 */
export function CleanupWorktreesDialog({ props, resolve, cancel }: DialogRenderProps<CleanupWorktreesProps, readonly string[]>) {
  const project = useProjectsStore((s) => s.byId[props.project]?.name ?? props.project);
  // Rows a caller picked come without their kind: each takes it from the dry run once it answers.
  const preview = useResource(cleanable, props.rows.some((r) => !r.kind) ? props.project : null)?.data;
  const rows = preview ? props.rows.map((r) => (r.kind ? r : (preview.find((p) => p.path === r.path) ?? r))) : props.rows;
  const [picked, setPicked] = useState<readonly string[]>(() => props.rows.map((r) => r.path));
  const toggle = (path: string) => {
    setPicked((cur) => (cur.includes(path) ? cur.filter((x) => x !== path) : props.rows.map((r) => r.path).filter((x) => x === path || cur.includes(x))));
  };
  const base = rows.find((r) => r.baseRef)?.baseRef ?? "";
  const words = cleanupWords(rows.length, picked.length, base);
  return (
    <DialogContent data-testid="cleanup-dialog">
      <DialogHeader>
        <DialogTitle data-testid="cleanup-title">Clean up worktrees</DialogTitle>
        <DialogSubtitle>
          <span className="truncate" data-testid="cleanup-project">
            {project}
          </span>
          <span data-testid="cleanup-about">{words.about}</span>
        </DialogSubtitle>
      </DialogHeader>
      <DialogBody>
        <ul className="max-h-72 overflow-y-auto rounded-md border p-0.5" data-testid="cleanup-rows">
          {rows.map((r) => (
            <Row key={r.path} row={r} picked={picked.includes(r.path)} onToggle={toggle} />
          ))}
        </ul>
        <DialogDescription data-testid="cleanup-body">{words.body}</DialogDescription>
      </DialogBody>
      <DialogButtons>
        <DialogButton data-testid="cleanup-cancel" onClick={cancel}>
          Cancel
        </DialogButton>
        <DialogButton
          main
          destructive
          disabled={picked.length === 0}
          data-testid="cleanup-ok"
          onClick={() => {
            if (picked.length > 0) resolve(picked);
          }}
        >
          {words.confirm}
        </DialogButton>
      </DialogButtons>
    </DialogContent>
  );
}
