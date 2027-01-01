import { useMemo } from "react";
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
import { useDrawnValue } from "@/lib/dialogDrawn";
import { lossFiles, lossLine, uncommittedCount } from "@/lib/leftovers";
import type { DialogRenderProps } from "@/lib/openDialog";
import { useClosesWhenGone, type AskedAnswer } from "@/stores/askedOpenDialog";
import { openCheckoutDiff } from "@/stores/filePanel";
import { findWorktree, useProjectsStore } from "@/stores/projects";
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

/** The worktree the dialog asks about, and what the call does with its branch. */
export interface RemoveWorktreeProps {
  projectId: string;
  path: string;
  /** A call's delete-branch: its branch goes too, when merged (with force, always). */
  deleteBranch?: boolean;
  /** A call's force: removed while something holds it. */
  force?: boolean;
  /** The caller's ask that waits for it (worktree.delete with ask); none for a confirm. */
  asked?: AskedAnswer | null;
}

/** The user's Remove, and whether the dialog showed uncommitted files then: that yes accepts their loss. */
export interface RemoveWorktreeAnswer {
  lossShown: boolean;
}

/** What becomes of the folder and the branch: the branch stays, unless the call deletes it (when merged; with force, always). */
function fate(p: RemoveWorktreeProps, branch: string): string {
  if (!branch) return "Its folder is deleted.";
  if (!p.deleteBranch) return "Its folder is deleted. The branch stays.";
  return p.force ? "Its folder and its branch are deleted." : "Its folder is deleted, and its branch too when it is merged.";
}

/**
 * worktree.delete's question (RemoveWorktree, ./openRemoveWorktree.ts): "Remove this worktree?",
 * `project @ branch` under it, and what goes. With uncommitted entries, the files that are lost, the
 * warning above the buttons and Show diff (the Diff tab; the dialog closes). No button has the
 * keyboard: ⌘Enter or a click removes, Escape cancels.
 */
export function RemoveWorktreeDialog({ props, resolve, cancel }: DialogRenderProps<RemoveWorktreeProps, RemoveWorktreeAnswer>) {
  const { projectId, path } = props;
  const project = useProjectsStore((s) => s.byId[projectId]?.name ?? "");
  const branch = useProjectsStore((s) => findWorktree(s, projectId, path)?.branch ?? "");
  const count = useProjectsStore((s) => {
    const w = findWorktree(s, projectId, path);
    return w ? uncommittedCount(w.status) : 0;
  });
  useClosesWhenGone(useProjectsStore((s) => findWorktree(s, projectId, path) !== undefined), false, props.asked ?? null, "the worktree was removed while its dialog was open", cancel);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dirty = count > 0;
  return (
    <DialogContent data-testid="remove-worktree-dialog" data-dirty={dirty || undefined}>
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
          {fate(props, branch)}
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
                cancel();
                openCheckoutDiff("current", projectId, path);
              }}
            >
              Show diff
            </DialogButton>
          )
        }
      >
        <DialogButton data-testid="remove-worktree-cancel" onClick={cancel}>
          Cancel
        </DialogButton>
        <DialogButton
          main
          destructive
          data-testid="remove-worktree-ok"
          onClick={() => {
            resolve({ lossShown: dirty });
          }}
        >
          Remove worktree
        </DialogButton>
      </DialogButtons>
    </DialogContent>
  );
}
