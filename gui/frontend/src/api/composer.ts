/**
 * What composer.stage holds for a thread until a window shows its composer
 * (internal/store/composer): composer.take gives it to this window and the daemon holds it no
 * longer, so another window, or this one after a reload, does not put it in a second time.
 */
import { invokeCommand } from "./command";

/** A file staged with it: its path among the daemon's attachments and the name it had. */
export interface HeldAttachment {
  path: string;
  name: string;
}

/** One composer.stage: the text as the composer shows it (a quote with its source first) and its files. */
export interface HeldItem {
  text: string;
  attachments: readonly HeldAttachment[];
}


function heldFiles(v: unknown): HeldAttachment[] {
  return (Array.isArray(v) ? v : []).flatMap((f): HeldAttachment[] => {
    const a = f as { path?: unknown; name?: unknown } | null;
    return typeof a?.path === "string" && a.path !== "" ? [{ path: a.path, name: typeof a.name === "string" ? a.name : "" }] : [];
  });
}

function item(v: unknown): HeldItem | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as { text?: unknown; attachments?: unknown };
  const attachments = heldFiles(o.attachments);
  const text = typeof o.text === "string" ? o.text : "";
  return text === "" && attachments.length === 0 ? null : { text, attachments };
}

/** The files composer.open staged for a compose tab (its `attachments` param, JSON); none for an empty or unreadable one. */
export function attachmentsParam(json: string | undefined): HeldAttachment[] {
  if (!json) return [];
  try {
    return heldFiles(JSON.parse(json));
  } catch {
    return [];
  }
}

/** Takes what is held for threadId, the oldest first; none when nothing is. Rejects when the daemon cannot be reached or refuses. */
export async function takeHeld(threadId: string): Promise<HeldItem[]> {
  // The window's own (composer.take is ForWindow): a view, which the daemon reads as the app's window.
  const ctx = { activeView: "thread", activeThreadId: threadId, activeWorkspaceId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "" };
  const res = await invokeCommand("composer.take", ctx, { thread: threadId });
  if (res.exitCode) throw new Error(res.message);
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.resultJson || "{}");
  } catch {
    return [];
  }
  const items = (parsed as { items?: unknown }).items;
  return Array.isArray(items) ? items.flatMap((v) => item(v) ?? []) : [];
}
