import { PageService } from "@/gen/codefoundry/v1/page_pb";
import type { ArtifactCapability, PageCommands } from "@/pagelib/view";
import type { ArtifactDocument } from "./artifactPermissions";
import { daemon } from "./endpoint";

// Route a pending call to the right cancellation group. The daemon checks
// its own catalog, including the exact command and argument schema.
const groups = {
  "thread.pin": "threads.manage", "thread.rename": "threads.manage", "thread.archive": "threads.manage",
  "pr.refresh": "pr.read",
  "pr.comment": "pr.review", "pr.review": "pr.review", "pr.review.request": "pr.review",
  "pr.merge": "pr.manage", "pr.auto-merge": "pr.manage", "pr.revert": "pr.manage", "pr.checkbox": "pr.manage",
  "pr.ready": "pr.manage", "pr.draft": "pr.manage", "pr.close": "pr.manage", "pr.reopen": "pr.manage",
} as const satisfies Partial<Record<keyof PageCommands, ArtifactCapability>>;

export const artifactActions = Object.keys(groups);
export function artifactActionGroup(name: string) {
  return Object.hasOwn(groups, name) ? groups[name as keyof typeof groups] : undefined;
}

type Question = { caller: string; title: string; message: string; label: string; tone: string };
type Stopped = { ok: false; error: string; reason: "cancelled" | "declined" | "timeout" };
type Ask = (command: string, question: Question, signal: AbortSignal) => Promise<Stopped | null>;

// This is one invocation. Never use the reconnecting subscription transport
// for writes. Continue reading while the prompt is open so the daemon can
// withdraw the question on revocation, even before the page change arrives.
export async function runArtifactAction(doc: ArtifactDocument, command: string, argsJson: string, lifetime: AbortSignal, confirmAction: Ask) {
  const client = await daemon.client(PageService);
  lifetime.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => { controller.abort(); };
  lifetime.addEventListener("abort", cancel, { once: true });
  let asked = false;
  const prompt: { stopped?: Stopped } = {};
  try {
    const stream = client.invokeArtifactAction({ ...doc, command, argsJson }, { signal, timeoutMs: 123000 });
    for await (const { value } of stream) {
      signal.throwIfAborted();
      if (value.case === "dataJson") {
        return { ok: true, data: JSON.parse(value.value) as unknown, exitCode: 0, message: "", asked: false };
      }
      if (value.case !== "question" || asked || !value.value.id) throw new Error("Invalid action confirmation");
      asked = true;
      const question = value.value;
      void confirmAction(command, question, signal).then(async result => {
        if (signal.aborted) return;
        if (result) {
          prompt.stopped = result;
          cancel();
          return;
        }
        await client.approveArtifactAction({ documentId: doc.documentId, confirmationId: question.id }, { signal, timeoutMs: 15000 });
      }).catch(() => { cancel(); });
    }
    throw new Error("Action ended without a result");
  } catch (error) {
    if (prompt.stopped) return prompt.stopped;
    throw error;
  } finally {
    lifetime.removeEventListener("abort", cancel);
    cancel();
  }
}
