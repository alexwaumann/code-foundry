import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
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
import type { CleanupRowView } from "@/api/project";
import { cleanupWords } from "@/lib/cleanup";
import { answerCleanupWorktrees, toggleCleanupPick, useCleanupWorktreesStore } from "@/stores/cleanupWorktrees";
import { useProjectsStore } from "@/stores/projects";

/** Why it may go, as a word: "Merged", "Squash-merged", "No commits". */
function kindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function Row({ row, picked }: { row: CleanupRowView; picked: boolean }) {
  const id = `cleanup-pick-${row.path}`;
  return (
    <li className="flex h-8 items-center gap-2.5 px-2" data-testid="cleanup-row" data-path={row.path} data-picked={picked || undefined}>
      <Checkbox
        id={id}
        checked={picked}
        data-testid="cleanup-pick"
        onCheckedChange={() => {
          toggleCleanupPick(row.path);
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

/**
 * worktree.cleanup's question (stores/cleanupWorktrees.tsx): the project and where the work already
 * is under the title, a ticked row per worktree that would go (branch, and why in a word), and that
 * the branches stay. The user unticks what should stay; Remove takes the ones ticked. It opens only
 * with something to remove. No button has the keyboard: ⌘Enter or a click removes, Escape cancels.
 */
export function CleanupWorktreesDialog() {
  const pending = useCleanupWorktreesStore((s) => s.pending);
  const project = useProjectsStore((s) => (pending ? (s.byId[pending.project]?.name ?? pending.project) : ""));
  const rows = pending?.rows ?? [];
  const picked = pending?.picked ?? [];
  const base = rows.find((r) => r.baseRef)?.baseRef ?? "";
  const words = cleanupWords(rows.length, picked.length, base);
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) answerCleanupWorktrees(false);
      }}
    >
      <DialogContent width={448} data-testid="cleanup-dialog">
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
              <Row key={r.path} row={r} picked={picked.includes(r.path)} />
            ))}
          </ul>
          <DialogDescription data-testid="cleanup-body">{words.body}</DialogDescription>
        </DialogBody>
        <DialogButtons>
          <DialogButton
            data-testid="cleanup-cancel"
            onClick={() => {
              answerCleanupWorktrees(false);
            }}
          >
            Cancel
          </DialogButton>
          <DialogButton
            main
            destructive
            disabled={picked.length === 0}
            data-testid="cleanup-ok"
            onClick={() => {
              answerCleanupWorktrees(true);
            }}
          >
            {words.confirm}
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
