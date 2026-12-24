import type { InvokeResultView, UiContextView } from "@/api/command";
import type { LineageData } from "./lineage";

/** The daemon's targetThreads and ResolveID. The palette can supply a unique suffix.
 * Leave an unknown or ambiguous ref for the daemon to refuse. */
export function threadTargets(args: Readonly<Record<string, string>>, ctx: Pick<UiContextView, "activeThreadId">, threads: LineageData): string[] {
  const ids = (args.ids ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const one = args.id || ctx.activeThreadId;
  if (!ids.length && one) ids.push(one);
  const resolve = (ref: string) => {
    if (ref.startsWith("s-") || ref.length < 4 || threads.byId[ref]) return ref;
    const matches = Object.keys(threads.byId).filter((id) => id.endsWith(ref));
    return matches.length === 1 ? matches[0] ?? ref : ref;
  };
  return [...new Set(ids.map(resolve))];
}

/** commands_thread_bulk.go ThreadsResult, also embedded in SpaceMoveResult. */
export interface ThreadBatch {
  done: string[];
  failed: { id: string; error: string }[];
  summary: string;
}

function verb(name: string, args: Readonly<Record<string, string>>): string | null {
  switch (name) {
    case "thread.archive": return args.archived === "false" ? "unarchived" : "archived";
    case "thread.snooze": return args.save === "true" ? "saved for later" : "snoozed";
    case "thread.unsnooze": return "unsnoozed";
    case "thread.remove": return "removed";
    case "thread.unread": return "marked unread";
    case "thread.space.move": return "moved";
    default: return null;
  }
}

/** A refusal inside a batch is a successful RPC. A nonzero exit without a readable
 * breakdown must never turn the entire request into a success. */
export function threadBatch(name: string, args: Readonly<Record<string, string>>, res: InvokeResultView): ThreadBatch | undefined {
  if (!args.ids && !args["descendants-of"]) return;
  const action = verb(name, args);
  if (!action) return;
  try {
    const r = JSON.parse(res.resultJson) as Partial<ThreadBatch> | null;
    if (Array.isArray(r?.done) && r.done.every((id) => typeof id === "string") && Array.isArray(r.failed) && r.failed.every((f) => typeof f.id === "string" && typeof f.error === "string")) {
      return { done: r.done, failed: r.failed, summary: `${String(r.done.length)} ${action}, ${String(r.failed.length)} failed` };
    }
  } catch {
    // A result that cannot be read counts as none.
  }
  if (res.exitCode) throw new Error(res.message || "Could not determine which threads changed.");
}
