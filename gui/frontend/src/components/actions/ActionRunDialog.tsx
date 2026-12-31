import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getActionRun, type ActionRunOutputView } from "@/api/actions";
import { errorMessage } from "@/api/stream";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { exitLine } from "@/lib/actions";
import { tildify } from "@/lib/path";
import { runAction } from "@/stores/actionActions";
import { closeActionRunOutput, useActionDialogStore } from "@/stores/actionDialog";
import { findWorktree, useProjectsStore } from "@/stores/projects";

type Load = { phase: "loading" } | { phase: "loaded"; data: ActionRunOutputView } | { phase: "error"; message: string };

/** Where the run was: `project @ branch`, the project alone off a branch, else the folder. */
function useRunPlace(projectId: string, path: string): string {
  const project = useProjectsStore((s) => s.byId[projectId]?.name ?? "");
  const branch = useProjectsStore((s) => findWorktree(s, projectId, path)?.branch ?? "");
  if (!project) return tildify(path);
  return branch ? `${project} @ ${branch}` : project;
}

/** The title: the action's name, quoted, and that it failed. */
function Title({ name }: { name: string }) {
  return <DialogTitle className="break-words">“{name}” failed</DialogTitle>;
}

function Loaded({ name, data }: { name: string; data: ActionRunOutputView }) {
  const { run, output, truncated } = data;
  const place = useRunPlace(run.projectId, run.worktreePath);
  const owner = run.threadId ? ({ kind: "thread", threadId: run.threadId } as const) : ({ kind: "worktree", projectId: run.projectId, path: run.worktreePath } as const);
  return (
    <>
      <DialogHeader>
        <Title name={name} />
        <DialogSubtitle>
          {/* The folder itself when the line names its project. */}
          <Tip label={run.worktreePath} align="start">
            <DialogDescription className="truncate" data-testid="action-run-place">
              {place}
            </DialogDescription>
          </Tip>
        </DialogSubtitle>
      </DialogHeader>
      <DialogBody>
        <DialogNotice tone="error" className="mt-0" data-testid="action-run-meta">
          {exitLine(run.exitCode, run.startedAtMs, run.finishedAtMs)}
        </DialogNotice>
        {/* The command, every line of it, and what it printed. */}
        <pre className="max-h-72 overflow-auto rounded-lg border bg-cf-surface p-3 text-body-sm font-mono whitespace-pre-wrap" data-testid="action-run-output">
          {run.command
            .split("\n")
            .map((line) => `$ ${line}\n`)
            .join("")}
          {truncated && <span className="text-cf-text-muted">…{"\n"}</span>}
          {output || <span className="text-cf-text-muted">(no output)</span>}
        </pre>
      </DialogBody>
      <DialogButtons>
        <DialogButton onClick={closeActionRunOutput}>Close</DialogButton>
        <DialogButton
          main
          data-testid="action-run-again"
          onClick={() => {
            closeActionRunOutput();
            void runAction(run.actionId, owner);
          }}
        >
          Run in terminal
        </DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * A finished background run's captured output (action.runs and action.output), for the
 * failed-setup toast's Open: the daemon runs worktree-create actions in the background, so
 * there is no tab to show. Under the title where it ran, then how it ended in the error colour,
 * the command and its output. "Run in terminal" runs the action again for the thread, as a tab.
 */
function RunOutput({ runId, name }: { runId: string; name: string }) {
  const [load, setLoad] = useState<Load>({ phase: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    getActionRun(runId, undefined, ac.signal).then(
      (data) => {
        setLoad(data ? { phase: "loaded", data } : { phase: "error", message: "The daemon no longer remembers this run." });
      },
      (err: unknown) => {
        if (!ac.signal.aborted) setLoad({ phase: "error", message: errorMessage(err) });
      },
    );
    return () => {
      ac.abort();
    };
  }, [runId]);

  if (load.phase === "loaded") return <Loaded name={name} data={load.data} />;
  return (
    <>
      <DialogHeader>
        <Title name={name} />
      </DialogHeader>
      {load.phase === "loading" ? (
        <p className="mt-4 flex items-center gap-2 text-body-sm text-cf-text-muted">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Loading the output…
        </p>
      ) : (
        <DialogNotice tone="error">{load.message}</DialogNotice>
      )}
      <DialogButtons>
        <DialogButton onClick={closeActionRunOutput}>Close</DialogButton>
      </DialogButtons>
    </>
  );
}

/** The failed setup run's output (stores/actionDialog.ts runId). */
export function ActionRunDialog() {
  const runId = useActionDialogStore((s) => s.runId);
  const seq = useActionDialogStore((s) => s.seq);
  const name = useActionDialogStore((s) => s.runName);
  return (
    <Dialog
      open={runId !== null}
      onOpenChange={(o) => {
        if (!o) closeActionRunOutput();
      }}
    >
      <DialogContent width={560} data-testid="action-run-dialog">
        {runId !== null && <RunOutput key={seq} runId={runId} name={name} />}
      </DialogContent>
    </Dialog>
  );
}
