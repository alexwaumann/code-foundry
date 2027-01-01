import { useEffect, useState, useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { getActionRun, type ActionRunOutputView } from "@/api/actions";
import { errorMessage } from "@/api/stream";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { exitLine } from "@/lib/actions";
import type { DialogRenderProps } from "@/lib/openDialog";
import type { ShownRun } from "./openActionDialog";
import { tildify } from "@/lib/path";
import { runAction } from "@/stores/actionActions";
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

/** How the dialog closes: Close, and Run in terminal as it starts the run again. */
interface Closes {
  onClose: () => void;
  onRunAgain: () => void;
}

function Loaded({ name, data, onClose, onRunAgain }: { name: string; data: ActionRunOutputView } & Closes) {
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
        <DialogButton onClick={onClose}>Close</DialogButton>
        <DialogButton
          main
          data-testid="action-run-again"
          onClick={() => {
            onRunAgain();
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
function RunOutput({ runId, name, onClose, onRunAgain }: { runId: string; name: string } & Closes) {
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

  if (load.phase === "loaded") return <Loaded name={name} data={load.data} onClose={onClose} onRunAgain={onRunAgain} />;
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
        <DialogButton onClick={onClose}>Close</DialogButton>
      </DialogButtons>
    </>
  );
}

/** What the run's output is opened with (./openActionDialog.ts): the run it shows, which another can take the place of. */
export interface ActionRunOutputProps {
  run: ShownRun;
}

/**
 * The failed setup run's output (ActionRunOutput, ./openActionDialog.ts). Another run shown in it
 * is drawn afresh, as a new dialog would be: loading, scrolled to the top, and the first run's
 * answer dropped if it comes late.
 */
export function ActionRunOutputDialog({ props, resolve, cancel }: DialogRenderProps<ActionRunOutputProps, void>) {
  const run = useSyncExternalStore(props.run.subscribe, props.run.current);
  return (
    <DialogContent
      width="md"
      data-testid="action-run-dialog"
      onInteractOutside={(e) => {
        // A toast's button is not the backdrop: another failed run's Open shows that run here.
        if (e.target instanceof Element && e.target.closest("[data-sonner-toaster]")) e.preventDefault();
      }}
    >
      <RunOutput key={run.seq} runId={run.runId} name={run.name} onClose={cancel} onRunAgain={resolve} />
    </DialogContent>
  );
}
