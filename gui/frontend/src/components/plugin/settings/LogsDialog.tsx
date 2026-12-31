import { useEffect, useState } from "react";
import { pluginLogs, type PluginLogLineView } from "@/api/plugin";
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
import { errorMessage } from "@/api/stream";
import { cn } from "@/lib/utils";
import { splitPathTail, tildify } from "@/lib/path";
import { openInEditor } from "@/components/viewer/fileActions";

function clock(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

/** A line's level when it is one to notice (a warning, an error), else nothing: most lines need no word before them. */
function levelWord(l: PluginLogLineView): string {
  return l.level === "error" || l.level === "warning" ? l.level : "";
}

/**
 * The tail of a plugin's log (stderr, its log lines and the daemon's own lines about it),
 * re-read 2 s after each read while open. The file's path is under the title.
 */
export function LogsDialog({ plugin, displayName, onClose }: { plugin: string; displayName: string; onClose: () => void }) {
  const [lines, setLines] = useState<PluginLogLineView[]>([]);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      pluginLogs(plugin, 300, ctl.signal)
        .then((r) => {
          setLines(r.lines);
          setPath(r.path);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!ctl.signal.aborted) setError(errorMessage(err));
        })
        .finally(() => {
          // The next read once this one is back: a slow daemon never has two in flight.
          if (!ctl.signal.aborted) t = setTimeout(load, 2000);
        });
    };
    load();
    return () => {
      ctl.abort();
      clearTimeout(t);
    };
  }, [plugin]);
  // In the user's editor: a File tab does not show what is in the app's own folder, where the log is.
  const openFile = () => {
    openInEditor({ project: "", dir: splitPathTail(path).head || "/", file: path });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent width={560} className="flex max-h-[80vh] flex-col" data-testid="plugin-logs">
        <DialogHeader>
          <DialogTitle className="break-words">Log of {displayName}</DialogTitle>
          <DialogSubtitle>
            <DialogDescription className="font-mono break-all">{path ? tildify(path) : "…"}</DialogDescription>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1">
          <div className="h-full min-h-40 overflow-auto rounded-md border border-cf-border bg-cf-surface-sunken/40 px-3 py-2 font-mono text-caption select-text" data-testid="plugin-logs-lines">
            {lines.length === 0 && !error && <p className="text-cf-text-muted">Nothing logged yet.</p>}
            {lines.map((l) => (
              <div key={l.seq} className="flex gap-3 whitespace-pre-wrap text-cf-text">
                <span className="shrink-0 text-cf-text-muted tabular-nums">{clock(l.timeMs)}</span>
                {levelWord(l) && <span className={cn("shrink-0", l.level === "error" ? "text-cf-error-text" : "text-cf-warning-text")}>{levelWord(l)}</span>}
                <span className="min-w-0 break-words">{l.text}</span>
              </div>
            ))}
          </div>
        </DialogBody>
        {error && <DialogNotice tone="error">{error}</DialogNotice>}
        <DialogButtons start={path && <DialogButton onClick={openFile} data-testid="plugin-logs-open">Open the file</DialogButton>}>
          <DialogButton onClick={onClose} data-testid="plugin-logs-close">Close</DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
