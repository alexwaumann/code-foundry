import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { daemonStopped } from "@/api/stream";
import { StartDaemonButton } from "@/components/status/StartDaemonButton";
import { runCommand } from "@/stores/commands";
import { useHealthStore } from "@/stores/health";
import { useLayoutStore } from "@/stores/layout";

/** How long a daemon that answers may leave the window without a layout before the notice offers a restart. */
export const LAYOUT_OVERDUE_MS = 5000;

/**
 * What the pane area shows while the window shell cannot draw (components/shell/Shell.tsx): the
 * daemon has not sent a layout in a while. One that is starting or away is waited for. One that
 * answers and still sends none is most likely older than this window: a version that is too old
 * gets the update dialog over this (lib/update.ts daemonTooOld), but one built locally says "dev",
 * which is never too old, so the notice offers the restart itself. One stopped with daemon.stop
 * stays off until the notice's Start. Drawn as one pane, like the empty space.
 */
export function ShellNotice() {
  const answers = useHealthStore((s) => s.status === "ok");
  const stopped = useHealthStore((s) => s.status === "error" && daemonStopped(s.error));
  const [overdue, setOverdue] = useState(false);
  useEffect(() => {
    if (!answers) return;
    const timer = setTimeout(() => {
      setOverdue(true);
    }, LAYOUT_OVERDUE_MS);
    return () => {
      clearTimeout(timer);
      setOverdue(false);
    };
  }, [answers]);
  return (
    <main className="absolute inset-0 flex min-h-0 min-w-0 items-center justify-center overflow-hidden rounded-pane border border-cf-divider bg-cf-surface p-6 shadow-xs" data-testid="shell-notice" data-notice="no-layout">
      {stopped ? <Stopped /> : overdue ? <NoLayout /> : <p className="text-body text-cf-text-muted">Waiting for the daemon to send this window&apos;s layout…</p>}
    </main>
  );
}

/** The daemon was stopped with daemon.stop, which nothing undoes by itself: Start it. */
function Stopped() {
  return (
    <div className="flex max-w-md flex-col gap-3" data-testid="shell-daemon-stopped">
      <h2 className="text-heading text-cf-text">The daemon is stopped</h2>
      <p className="text-body text-cf-text-muted">It was stopped on purpose, so the app does not start it again by itself.</p>
      <div className="flex gap-2">
        <StartDaemonButton />
      </div>
    </div>
  );
}

/** The daemon answers and sends no layout: what that means, and Restart now (app.restart, which asks first when it cuts threads off). */
function NoLayout() {
  const [restarting, setRestarting] = useState(false);
  return (
    <div className="flex max-w-md flex-col gap-3" data-testid="shell-no-layout">
      <h2 className="text-heading text-cf-text">The daemon has not sent this window&apos;s layout</h2>
      <p className="text-body text-cf-text-muted">There is nothing to show here without it. The running daemon may be older than this window. Restart it, and the app opens again on this version.</p>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={restarting}
          onClick={() => {
            setRestarting(true);
            void runCommand("app.restart").then(setRestarting);
          }}
          data-testid="shell-no-layout-restart"
        >
          {restarting ? "Restarting…" : "Restart now"}
        </Button>
      </div>
    </div>
  );
}

/** The line under the pane grid while the daemon keeps a newer build's layout in memory. */
export const NEWER_LAYOUT_TEXT = "This layout was saved by a newer version of Code Foundry. Changes to it are not saved until you update.";

/**
 * One quiet line under the pane grid when a newer build wrote the stored layout
 * (LayoutState.newerBuild): the daemon left it on disk as it was and works on what this build
 * understands of it in memory, so the user's changes to it last until the daemon stops. Nothing
 * is wrong with what is shown; no action.
 */
export function NewerLayoutLine() {
  const newer = useLayoutStore((s) => s.newerBuild);
  if (!newer) return null;
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1.5 px-1 pt-1.5 text-cf-text-muted" data-testid="shell-newer-layout" role="status">
      <Info aria-hidden className="size-3 shrink-0" />
      <Tip label={NEWER_LAYOUT_TEXT} whenTruncated side="top">
        <span className="truncate text-caption">{NEWER_LAYOUT_TEXT}</span>
      </Tip>
    </div>
  );
}
