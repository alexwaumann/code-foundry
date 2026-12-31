import { useMemo } from "react";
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
import { useDrawnValue } from "@/lib/dialogDrawn";
import { lossFiles, lossLine, uncommittedCount } from "@/lib/leftovers";
import { openCheckoutDiff } from "@/stores/filePanel";
import { findWorktree, useProjectsStore } from "@/stores/projects";
import { answerRemoveWorktree, useRemoveWorktreeStore } from "@/stores/removeWorktree";
import { useResource } from "@/stores/resource";
import { detailKey, worktreeDetailResource } from "@/stores/worktreeDetail";

/**
 * The uncommitted files that go, from the worktree's detail (what the Diff tab watches for changes):
 * the first eight paths, a line each, then "and N more". Until the detail answers, as many blank lines
 * as git's count asks for, so that the dialog opens at its size and the names fill it in.
 */
function LostFiles({ projectId, path, count }: { projectId: string; path: string; count: number }) {
  const entry = useResource(worktreeDetailResource, detailKey(projectId, path));
  // The worktree goes as the dialog closes: its files as they were asked about until then.
  const data = entry?.data;
  const files = useDrawnValue(useMemo(() => (data ? data.files.filter((f) => f.uncommitted).map((f) => f.path) : null), [data]));
  if (files === null) {
    const { names, more } = lossFiles(Array.from({ length: count }, (_, i) => String(i)), count);
    return (
      <ul className="invisible text-code" aria-hidden data-testid="remove-worktree-loss-files-waiting">
        {names.map((k) => (
          <li key={k}>&nbsp;</li>
        ))}
        {more > 0 && <li className="text-body-sm">&nbsp;</li>}
      </ul>
    );
  }
  const { names, more } = lossFiles(files, Math.max(count, files.length));
  if (names.length === 0 && more === 0) return null;
  return (
    <ul className="min-w-0 text-code text-cf-text-secondary" data-testid="remove-worktree-loss-files">
      {names.map((n) => (
        <li key={n} className="truncate">
          {n}
        </li>
      ))}
      {more > 0 && <li className="text-body-sm text-cf-text-muted">and {String(more)} more</li>}
    </ul>
  );
}

/** What becomes of the folder and the branch: the branch stays, unless the call deletes it (when merged; with force, always). */
function fate(p: { deleteBranch?: boolean; force?: boolean } | null, branch: string): string {
  if (!branch) return "Its folder is deleted.";
  if (!p?.deleteBranch) return "Its folder is deleted. The branch stays.";
  return p.force ? "Its folder and its branch are deleted." : "Its folder is deleted, and its branch too when it is merged.";
}

/**
 * worktree.delete's question (stores/removeWorktree.ts): "Remove this worktree?", `project @ branch`
 * under it, and what goes. With uncommitted entries, the files that are lost, the warning above the
 * buttons and Show diff (the Diff tab; the dialog closes). No button has the keyboard: ⌘Enter or a
 * click removes, Escape cancels.
 */
export function RemoveWorktreeDialog() {
  const pending = useRemoveWorktreeStore((s) => s.pending);
  const projectId = pending?.projectId ?? "";
  const path = pending?.path ?? "";
  const project = useProjectsStore((s) => s.byId[projectId]?.name ?? "");
  const branch = useProjectsStore((s) => (pending ? (findWorktree(s, projectId, path)?.branch ?? "") : ""));
  const count = useProjectsStore((s) => {
    const w = pending ? findWorktree(s, projectId, path) : undefined;
    return w ? uncommittedCount(w.status) : 0;
  });
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dirty = pending !== null && count > 0;
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) answerRemoveWorktree(false);
      }}
    >
      <DialogContent width={448} data-testid="remove-worktree-dialog" data-dirty={dirty || undefined}>
        <DialogHeader>
          <DialogTitle data-testid="remove-worktree-title">Remove this worktree?</DialogTitle>
          <DialogSubtitle>
            <span className="truncate" data-testid="remove-worktree-place">
              {project ? `${project} @ ${branch || name}` : branch || name}
            </span>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription className="break-words" data-testid="remove-worktree-body">
            {fate(pending, branch)}
          </DialogDescription>
          {dirty && <LostFiles projectId={projectId} path={path} count={count} />}
        </DialogBody>
        {dirty && <DialogNotice data-testid="remove-worktree-loss-count">{lossLine(count)}</DialogNotice>}
        <DialogButtons
          start={
            dirty && (
              <DialogButton
                data-testid="remove-worktree-show-diff"
                onClick={() => {
                  answerRemoveWorktree(false);
                  openCheckoutDiff("current", projectId, path);
                }}
              >
                Show diff
              </DialogButton>
            )
          }
        >
          <DialogButton
            data-testid="remove-worktree-cancel"
            onClick={() => {
              answerRemoveWorktree(false);
            }}
          >
            Cancel
          </DialogButton>
          <DialogButton
            main
            destructive
            data-testid="remove-worktree-ok"
            onClick={() => {
              answerRemoveWorktree(true);
            }}
          >
            Remove worktree
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
