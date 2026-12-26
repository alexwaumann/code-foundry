/**
 * The requests to edit a file (file.open --edit) that a save of the user's answers, as the
 * daemon's internal/command/commands_file_ask.go: every request for the saved file records the
 * save (askSaved), and --tell ends that request and tells its thread, as the user, that the file
 * was saved. A thread that was not told is the result's warning, and its untold.
 */
import { create } from "@bufbuild/protobuf";
import { RemovedThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { ReplyMark } from "../src/gen/codefoundry/v1/thread_pb";
import { sendMessage } from "./areas/conversation/messages";
import { removedLine } from "./areas/lifecycleWords";
import type { MockFiles } from "./files";
import type { InvokeOut } from "./gitops";
import { findTab, panes } from "./layoutcore/model";
import { tildePath } from "./requests";
import type { World } from "./world";

/** UntoldWarning: starts the warning of a save whose thread was not told, and why follows. */
export const UNTOLD_WARNING = "the thread that asked was not told: ";

/** core.FileAskParams: the params a File tab's request lives in. */
const ASK_PARAMS = ["edit", "askId", "asker", "note", "askSaved", "focus"];

/** fileAsk: a request standing in a File tab. */
export interface FileAsk {
  tab: string;
  id: string;
  thread: string;
  path: string;
  project: string;
  base: string;
  saved: string;
}

/** asks: the requests standing in File tabs of the file at real, in every space. */
export function fileAsks(world: World, files: MockFiles, real: string): FileAsk[] {
  const out: FileAsk[] = [];
  for (const sp of world.layout.state().spaces) {
    for (const p of panes(sp.root)) {
      for (const tb of p.tabs ?? []) {
        const q = tb.params ?? {};
        if (tb.kind !== "file" || !q.askId || !q.asker || files.realOf(q.path ?? "") !== real) continue;
        out.push({ tab: tb.id, id: q.askId, thread: q.asker, path: q.path ?? "", project: q.project ?? "", base: q.base ?? "", saved: q.askSaved ?? "" });
      }
    }
  }
  return out;
}

/** answer: records the save on the file's requests, and with tell tells that request's thread and ends it, first. */
export function answerAsks(world: World, res: InvokeOut, asks: readonly FileAsk[], tell: string, etag: string): InvokeOut {
  // The request as it was looked at, before the write: told even when a newer one took its tab since.
  const told = tell === "" ? undefined : asks.find((k) => k.id === tell);
  let rev = 0;
  for (const k of asks) {
    // Held to the request the tab had when looked at (core.AskSaved).
    const tab = findTab(world.layout.state(), k.tab)?.tab;
    if (tab?.params?.askId !== k.id) continue;
    const params = k === told ? Object.fromEntries(Object.entries(tab.params).filter(([name]) => !ASK_PARAMS.includes(name))) : { ...tab.params, askSaved: etag };
    const c = world.layout.apply({ op: "set_tab_params", tab: k.tab, params });
    if (c.changed) rev = c.rev;
  }
  const out: InvokeOut = rev > 0 ? { ...res, layoutRevision: BigInt(rev) } : res;
  if (tell === "") return out;
  if (!told) return untold(out, "its request to edit the file had ended");
  const id = told.thread;
  if (!world.threads.has(id)) {
    const nf = world.threadNotFound(id);
    const gone = nf.detail?.removed;
    return untold(out, gone ? removedLine(create(RemovedThreadSchema, gone)) : nf.message);
  }
  world.logs.calls.push(`send ${id} ${savedMessage(told)}`);
  sendMessage(world, { threadId: id, text: savedMessage(told), attachments: [], composerText: "", byThreadId: "", noNotify: false, reply: ReplyMark.UNSPECIFIED });
  return out;
}

/** untold: the warning, and in the JSON too (FileWritten.untold), since a page is given that alone. */
function untold(res: InvokeOut, why: string): InvokeOut {
  const written = JSON.parse(res.resultJson || "{}") as Record<string, unknown>;
  return { ...res, resultJson: JSON.stringify({ ...written, untold: why }), warnings: [...(res.warnings ?? []), UNTOLD_WARNING + why] };
}

/** savedMessage: the path as the user sees it, relative to the tab's checkout when it has a project, and nothing from the file. */
export function savedMessage(k: Pick<FileAsk, "path" | "project" | "base">): string {
  let shown = tildePath(k.path);
  const root = k.base.replace(/\/+$/, "");
  if (k.project && root && k.path.startsWith(`${root}/`)) shown = k.path.slice(root.length + 1);
  return `I saved ${shown}. Continue without reading its values.`;
}
