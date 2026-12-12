import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { confirmButtonLabel } from "@/api/command";
import { callFrontend, type FrontendCall } from "@/api/plugin";
import { requestConfirm, withdrawConfirm, type ConfirmRequest } from "@/stores/confirm";
import type { TaskKind } from "@/components/pr/readiness";
import type { PrRef } from "@/surfaces/pullrequestTarget";

type ThreadIntent = { caller: string; pr: PrRef } & (
  | { operation: "ask" | "explain" | "fix" | "link" }
  | { operation: "task"; kind: TaskKind }
);
export type ThreadOutcome = "done" | "declined" | "timeout" | "cancelled" | "failed";
export type ThreadPrompt = (intent: ThreadIntent, signal: AbortSignal, recheck: () => Promise<void>) => Promise<ThreadOutcome>;

function task(value: unknown): value is TaskKind {
  return value === "checks" || value === "review" || value === "conversations" || value === "conflicts" || value === "behind" || value === "review-request";
}

function threadIntent(name: string, value: unknown): ThreadIntent {
  if (value && typeof value === "object" &&
    "repo" in value && typeof value.repo === "string" && value.repo &&
    "number" in value && typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number > 0 &&
    "caller" in value && typeof value.caller === "string" && value.caller) {
    const pr = { slug: value.repo, number: value.number };
    const operation = name.slice("pr.thread.".length);
    if (operation === "task" && "kind" in value && task(value.kind)) return { pr, caller: value.caller, operation, kind: value.kind };
    if (operation === "link" || operation === "ask" || operation === "explain" || operation === "fix") return { pr, caller: value.caller, operation };
  }
  throw new Error("Invalid thread action");
}

async function confirm(pending: ConfirmRequest, signal: AbortSignal) {
  const timeout = new AbortController();
  const cancel = () => { withdrawConfirm(pending); };
  const timer = setTimeout(() => { timeout.abort(); cancel(); }, 90000);
  signal.addEventListener("abort", cancel, { once: true });
  let yes: boolean;
  try {
    yes = !signal.aborted && await requestConfirm(pending);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }

  if (timeout.signal.aborted) return { ok: false, error: "Confirmation timed out", reason: "timeout" } as const;
  if (signal.aborted) return { ok: false, error: "Action cancelled", reason: "cancelled" } as const;
  if (!yes) return { ok: false, error: "Action declined", reason: "declined" } as const;
  return null;
}

function destination(data: unknown) {
  if (data && typeof data === "object" && "url" in data && typeof data.url === "string" &&
    "caller" in data && typeof data.caller === "string" && data.caller) {
    const url = new URL(data.url);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      return { url, caller: data.caller };
    }
  }
  throw new Error("Invalid pull request destination");
}

// Only the shell gets the question. The document's promise stays pending
// until this window has answered and the daemon has completed the action.
export async function runFrontendCall(req: FrontendCall, signal: AbortSignal, prompt?: ThreadPrompt) {
  const { question, ...result } = await callFrontend(req, signal);
  if (req.command === "pr.link.open" || req.command === "pr.branch.copy") {
    signal.throwIfAborted();
    if (req.readOnly || question || result.asked || result.exitCode) throw new Error("Invalid pull request destination");
    if (req.command === "pr.branch.copy") {
      if (!result.data || typeof result.data !== "string") throw new Error("Missing branch");
      await Clipboard.SetText(result.data);
    } else {
      const { url, caller } = destination(result.data);
      if (url.origin !== "https://github.com") {
        const stopped = await confirm({
          guarded: true, caller, command: req.command, tone: "neutral", title: "Open " + url.host + " in your browser?",
          message: url.href, confirmLabel: "Open link",
        }, signal);
        if (stopped) return stopped;
        signal.throwIfAborted();
        // A refresh can remove the link while its prompt is queued. Check
        // the grant and the destination again before leaving the app.
        const check = await callFrontend(req, signal);
        signal.throwIfAborted();
        if (check.question || check.asked || check.exitCode) throw new Error("Link unavailable");
        const current = destination(check.data);
        if (url.href !== current.url.href || caller !== current.caller) throw new Error("Link changed");
      }
      await openExternal(url.href);
    }
    return { ...result, data: null };
  }
  if (req.command === "pr.github.open" || req.command === "pr.link.copy" || req.command === "pr.search.open") {
    // Only the daemon can supply the canonical link. Complete the gesture
    // in its originating window and keep the internal response local.
    signal.throwIfAborted();
    const url = result.data;
    if (req.readOnly || question || result.asked || result.exitCode || typeof url !== "string" || !url.startsWith("https://github.com/")) {
      throw new Error("Invalid pull request link");
    }
    if (req.command === "pr.link.copy") await Clipboard.SetText(url);
    else await openExternal(url);
    return { ...result, data: null };
  }
  if (req.command.startsWith("pr.thread.")) {
    signal.throwIfAborted();
    if (!prompt || req.readOnly || question || result.asked || result.exitCode) throw new Error("Invalid thread action");
    const intent = threadIntent(req.command, result.data);
    const outcome = await prompt(intent, signal, async () => {
      // An update or a revoked grant invalidates an already visible chooser.
      signal.throwIfAborted();
      const check = await callFrontend(req, signal);
      signal.throwIfAborted();
      if (check.question || check.asked || check.exitCode || JSON.stringify(check.data) !== JSON.stringify(result.data)) {
        throw new Error("Thread action changed");
      }
    });
    if (outcome === "done") return { ...result, data: null, message: "" };
    return { ok: false, reason: outcome, error: outcome === "timeout" ? "Confirmation timed out" :
      outcome === "failed" ? "Thread action unavailable" : "Action cancelled" };
  }
  if (!question) return result;
  if (req.readOnly || !question.id || !result.asked) throw new Error("Invalid action confirmation");

  const pending: ConfirmRequest = {
    guarded: true, caller: question.caller, title: question.title, message: question.message,
    command: req.command, confirmLabel: confirmButtonLabel(question.title, question.label),
    ...(question.tone === "success" ? { tone: "success" } : {}),
  };
  const stopped = await confirm(pending, signal);
  const confirmationId = question.id;
  if (stopped || signal.aborted) {
    // Release the slot even after the originating document disappears.
    // A lost dismissal expires on the daemon and can never run the command.
    void callFrontend(req, new AbortController().signal, { confirmationId, approved: false }).catch(() => {});
    return stopped ?? { ok: false, error: "Action cancelled", reason: "cancelled" };
  }
  const { question: again, ...done } = await callFrontend(req, signal, { confirmationId, approved: true });
  if (again || done.asked) throw new Error("Action needs another confirmation");
  return done;
}
