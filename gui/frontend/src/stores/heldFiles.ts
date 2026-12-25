/**
 * Files that composer.stage or composer.open staged for a composer, read back from the daemon
 * and attached to a draft. Apart from stores/composerStaged.ts, so that the compose tab's fill
 * (shell/composerDrafts.ts) does not load the thread store with it.
 */
import { MAX_ATTACHMENTS, notStagedNotice } from "@/lib/compose";
import type { HeldAttachment } from "@/api/composer";
import { readAttachmentFile } from "./attachments";
import { addStagedAttachments, getDraft } from "./compose";

/** Files staged with a composer.stage or a composer.open, read back from the daemon; null for one it no longer has. */
export type ReadHeld = readonly ({ file: File; stagedPath: string } | null)[];

/** Reads back each file that was staged (the attachment's bytes are the daemon's): null for one it no longer has. */
export function readHeld(files: readonly HeldAttachment[]): Promise<ReadHeld> {
  return Promise.all(
    files.map(async (f) => {
      const blob = await readAttachmentFile(f.path).catch(() => null);
      return blob ? { file: new File([blob], f.name || "attachment", { type: blob.type }), stagedPath: f.path } : null;
    }),
  );
}

/**
 * Attaches files read back (readHeld) to a draft with their staged paths, as many as a message
 * takes. Returns the notices: the files that are gone, and how many did not fit.
 */
export function attachHeld(key: string, files: readonly HeldAttachment[], read: ReadHeld): string[] {
  const notices: string[] = [];
  const gone = files.filter((_, i) => !read[i]).map((f) => f.name || f.path);
  if (gone.length > 0) notices.push(notStagedNotice(gone));
  const kept = read.flatMap((r) => (r ? [r] : []));
  const room = Math.max(0, MAX_ATTACHMENTS - getDraft(key).attachments.length);
  if (kept.length > room) notices.push(`At most ${String(MAX_ATTACHMENTS)} attachments per message; ${String(kept.length - room)} not attached`);
  addStagedAttachments(key, kept.slice(0, room));
  return notices;
}
