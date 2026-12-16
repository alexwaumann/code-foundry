/**
 * What a page is told that still follows the app with a call that was removed (`cf.on`,
 * `cfView.on`, `useEvent`). Its script keeps a stub of each, which gives no data and says here
 * that it was called. A page that drew from one shows nothing new, so the app says why where a
 * page's errors are: its strip, a page check and a plugin's log. The same goes for a page that
 * reads a part of a result where it was before it moved.
 */
import { movedFields } from "@/api/pageOperations";
import type { PageReads } from "@/pagelib/view";
import type { PageError } from "./pageErrors";

type Resource = keyof PageReads;

/** What follows the app in place of each call. */
const INSTEAD = { "cf.on": "cf.watch", "cfView.on": "cfView.watch", useEvent: "useResource" } as const;
export type RemovedCall = keyof typeof INSTEAD;

/** The resources that have what each source of `cf.on` gave; none for one that has no successor. */
export const PAGE_SOURCES: Readonly<Record<string, readonly Resource[]>> = {
  "thread-list": ["thread.list"],
  thread: ["thread.get", "thread.pending"],
  gh: ["pr.dashboard"],
  action: ["action.list", "action.runs"],
  plugin: ["plugin.list"],
  terminal: ["terminal.list"],
  project: ["project.list", "git.worktrees"],
  workspace: ["workspace.list"],
  settings: ["settings.get", "settings.file"],
  update: ["update.get"],
  ember: ["ember.board", "ember.status"],
  ui: [],
};

/** The same for `cfView.on` and `useEvent`, whose sources were a plugin's events. */
export const VIEW_SOURCES: Readonly<Record<string, readonly Resource[]>> = {
  threads: ["thread.list"],
  thread: ["thread.pending"],
  gh: ["pr.dashboard", "pr.detail", "repo.activity"],
  project: ["project.list", "git.worktrees", "git.changes"],
  workspace: ["workspace.list"],
  action: ["action.list", "action.runs"],
  gitops: ["git.operations"],
  settings: ["settings.get", "settings.file"],
  plugin: ["plugin.list", "plugin.installs"],
  update: ["update.get"],
};

/** The call as the page made it, on one line and no longer than a name is. */
const named = (call: RemovedCall, source: string) => `${call}(${JSON.stringify(source.slice(0, 40))})`;

/** The error for a call of `source` by a page; the page chooses that word and no other of it. */
export function removedCallError(call: RemovedCall, source: string): Omit<PageError, "count"> {
  const follow = INSTEAD[call];
  const table = call === "cf.on" ? PAGE_SOURCES : VIEW_SOURCES;
  const known = Object.hasOwn(table, source) ? table[source] : undefined;
  const was = named(call, source);
  const use = known?.length
    ? `Use ${known.map((name) => `${follow}("${name}", …)`).join(" and ")} instead of ${was}.`
    : known ? `Nothing replaces ${was}.` : `Use ${follow} for live data instead.`;
  return { call: was, code: "removed", message: `${call} was removed, so this part of the page gets no data. ${use}`, atMs: Date.now() };
}

/** By operation, the old places that a page can come across: what was below one of them went with it. */
export const MOVED_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(Object.entries(movedFields).map(([name, fields]) => {
  const was = Object.keys(fields);
  return [name, was.filter((path) => !was.some((above) => path.startsWith(above + ".")))];
}));

/** The error for a page that reads `field` of `name`'s result where it was; null if nothing was there, as the page chooses both words. */
export function movedFieldError(name: string, field: string): Omit<PageError, "count"> | null {
  const fields = Object.hasOwn(movedFields, name) ? movedFields[name] : undefined;
  const now = fields && Object.hasOwn(fields, field) ? fields[field] : undefined;
  if (!now) return null;
  return { call: name, code: "removed", message: `${name} has no ${field} any more, which this page reads. Use ${now.join(" and ")} instead.`, atMs: Date.now() };
}

/** What a self-contained page says when it calls one, or reads a part that moved (`cf:view:removed`, pageClient.js); null for any other message. */
export function removedCallOf(msg: Readonly<Record<string, unknown>>): Omit<PageError, "count"> | null {
  if (msg.type !== "cf:view:removed" || typeof msg.source !== "string") return null;
  if (typeof msg.field === "string") return movedFieldError(msg.source, msg.field);
  return removedCallError(msg.call === "useEvent" ? "useEvent" : "cfView.on", msg.source);
}
