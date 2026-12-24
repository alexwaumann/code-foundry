import { daemonStopped } from "@/api/stream";
import { Tip } from "@/components/ui/tooltip";
import { formatDuration } from "@/lib/duration";
import { displayVersion } from "@/lib/update";
import { cn } from "@/lib/utils";
import { useEventsStore } from "@/stores/events";
import { useHealthStore } from "@/stores/health";
import { useUpdateStore } from "@/stores/update";
import { StartDaemonButton } from "./StartDaemonButton";

const dot = {
  connecting: "bg-cf-warning",
  ok: "bg-cf-success",
  error: "bg-cf-error",
} as const;

/** Why the row says "no live updates": calls reach the daemon and its streams do not. */
const SILENT_DETAIL = "the daemon answers but its streams do not open; something on this Mac may be blocking ws://127.0.0.1";

/** The same on a daemon that is too old for this window, where the update chip beside it has the answer. */
const OLD_DAEMON_DETAIL = "this daemon is too old for the app; restart to finish the update";

/** "events" while the shared events stream is not open (connecting or reconnecting). */
function useDegradedStreams(): string {
  return useEventsStore((s) => (s.stream !== "open" ? "events" : ""));
}

/**
 * The daemon in the sidebar's status row: a status dot and its version (from
 * HealthService.Ping). The tooltip carries the rest: the status in words, the pid, the
 * uptime and, when unreachable, the error. `dotOnly` (the sidebar's rail): the dot alone,
 * its version and words in the tooltip with the rest, which opens to the right. A daemon that
 * `daemon.stop` left off has a Start button instead of its version, since nothing else starts it.
 */
export function DaemonStatus({ dotOnly = false }: { dotOnly?: boolean } = {}) {
  const status = useHealthStore((s) => s.status);
  const pid = useHealthStore((s) => s.health?.pid);
  const rawVersion = useHealthStore((s) => s.health?.version);
  const version = rawVersion && displayVersion(rawVersion);
  const uptime = useHealthStore((s) => s.health?.uptimeSeconds);
  const error = useHealthStore((s) => s.error);
  const degraded = useDegradedStreams();
  const silent = useEventsStore((s) => s.silent) && status === "ok";
  const oldDaemon = useUpdateStore((s) => s.oldDaemon);
  const stopped = status === "error" && daemonStopped(error);
  const label = status === "ok" ? "daemon" : stopped ? "daemon stopped" : status === "error" ? "daemon unreachable" : "connecting";
  const words = status === "ok" && (silent || degraded) ? (silent ? "no live updates" : `syncing ${degraded}…`) : "";
  const details = [label, dotOnly && version, dotOnly && words, pid !== undefined && `pid ${String(pid)}`, uptime !== undefined && `up ${formatDuration(uptime * 1000, { days: true, hours: true, minutes: true, seconds: true })}`, status === "error" && error, silent && (oldDaemon ? OLD_DAEMON_DETAIL : SILENT_DETAIL)]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <Tip label={details} align={dotOnly ? "center" : "start"} side={dotOnly ? "right" : undefined}>
        <div className={cn("flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap", dotOnly && "justify-center")} data-testid="daemon-status" aria-label={details}>
          <span className={cn("size-2 shrink-0 rounded-full", dot[status])} data-testid="status" data-status={status} aria-hidden />
          {!dotOnly && !stopped && version && <span data-testid="version">{version}</span>}
          {!dotOnly && words && <span className="shrink-0 text-cf-warning-text">{words}</span>}
        </div>
      </Tip>
      {!dotOnly && stopped && <StartDaemonButton size="xs" label="Start daemon" />}
    </>
  );
}
