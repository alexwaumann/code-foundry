import { PageService } from "@/gen/codefoundry/v1/page_pb";
import type { ArtifactDocument } from "./page";
import { daemon } from "./endpoint";
import { pageOperations } from "./pageOperations";
import { pageCallMs, pageReply, type PageReply } from "./plugin";

/** What a trusted page that is not a plugin's may run. The daemon checks again, with the
 * arguments. */
export const artifactActions: readonly string[] = [...pageOperations]
  .flatMap(([name, op]) => op.kind !== "read" && !op.pluginPagesOnly ? [name] : []);

type End<R> = (reply: PageReply, signal: AbortSignal, answer: { agree: () => Promise<PageReply>; withdraw: () => void }) => Promise<R>;

/** `yes`: the page's own to the question the command asks first. `threadId`: the thread the
 * page belongs to, from the window and never from the page, "" for none. */
interface ArtifactAction { command: string; argsJson: string; yes: boolean; threadId: string }

/** One action of a trusted HTML file, which `end` ends in this window. Never use the
 * reconnecting subscription transport for writes. */
export async function runArtifactAction<R>(doc: ArtifactDocument, action: ArtifactAction, lifetime: AbortSignal, end: End<R>): Promise<R> {
  const client = await daemon.client(PageService);
  lifetime.throwIfAborted();
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => { controller.abort(); };
  lifetime.addEventListener("abort", cancel, { once: true });
  try {
    const messages = client.invokeArtifactAction({ ...doc, ...action }, { signal, timeoutMs: pageCallMs(action.command, 123000) })[Symbol.asyncIterator]();
    const next = async () => {
      const message = await messages.next();
      if (message.done || !message.value.result) throw new Error("Action ended without a result");
      return pageReply(message.value.result);
    };
    const reply = await next();
    signal.throwIfAborted();
    const confirmationId = reply.question?.id;
    if (!confirmationId) {
      return await end(reply, signal, { agree: () => Promise.reject(new Error("Nothing was asked")), withdraw: cancel });
    }
    // Continue reading while the prompt is open, so the daemon can withdraw the question on
    // revocation even before the page change arrives. A yes is answered on this stream alone.
    const agreed = next();
    const ended = end(reply, signal, {
      agree: async () => {
        await client.approveArtifactAction({ documentId: doc.documentId, path: doc.path, confirmationId }, { signal, timeoutMs: 15000 });
        return agreed;
      },
      withdraw: cancel,
    });
    const revoked = agreed.then(() => ended, (err: unknown) => {
      // The user's no has closed the stream itself.
      if (signal.aborted) return ended;
      throw err;
    });
    return await Promise.race([ended, revoked]);
  } finally {
    lifetime.removeEventListener("abort", cancel);
    cancel();
  }
}
