/**
 * The pickers of thread.goto, pr.goto and file.goto (commands_view_thread_goto.go,
 * commands_view_pr_goto.go, commands_view_file_find.go): a call with pick has the user pick in
 * the switcher, which opens nothing, and the window names what was picked (dialog.answered done),
 * which the answer takes from the world's own records.
 */
import { appDialog, type MockAppDialog } from "../appDialogs";
import { CommandError } from "../errors";
import { normalizeSlug } from "../ghRules";
import { givenArg, type CallContext } from "../invoke";
import type { InvokeOut } from "../gitops";
import type { World } from "../world";
import { checkouts } from "./lifecycleBackend";

/** pickByName: with pick, what the switcher finds by what is in it is refused. */
function pickByName(d: MockAppDialog, c: CallContext): void {
  for (const name of ["text", "search"]) {
    if (givenArg(c, name)) throw new CommandError("invalid", `argument "${name}": ${d.name} picks by name: leave out ${name}`);
  }
}

/** pickParams: the query the picker starts with, when the call gives one. */
const pickParams = (a: Record<string, string>): Record<string, string> => ({ pick: "true", ...(a.query && { query: a.query }) });

const picked = (message: string, json: object): Promise<InvokeOut> => Promise.resolve({ message, resultJson: JSON.stringify({ windows: 0, ...json }) });

const threadPicker: MockAppDialog = {
  view: "thread.goto",
  name: "the Go to Thread picker",
  shows: "",
  guarded: true,
  pick: true,
  params: (_w, c, a) => {
    pickByName(threadPicker, c);
    return pickParams(a);
  },
  resolve: (world: World, id: string) => {
    let t;
    try {
      t = world.thread(id);
    } catch (e) {
      if (e instanceof CommandError) throw new CommandError(e.kind, `the thread that the user picked, ${id}: ${e.message}`, e.failed, e.detail);
      throw e;
    }
    return picked(`the user picked thread ${t.name ? `${t.name} (${t.id})` : t.id}`, { thread: { id: t.id, name: t.name } });
  },
};
appDialog("thread.goto", threadPicker);

/** gh.NormalizeSlug's check, of an owner/name pair. */
function validSlug(slug: string): boolean {
  try {
    normalizeSlug(slug);
    return true;
  } catch {
    return false;
  }
}

appDialog("pr.goto", {
  view: "pr.goto",
  name: "the Go to Pull Request picker",
  shows: "",
  guarded: true,
  pick: true,
  params: () => ({ pick: "true" }),
  resolve: (world: World, value: string) => {
    const at = value.lastIndexOf("#");
    const slug = at < 0 ? "" : value.slice(0, at);
    const n = Number(value.slice(at + 1));
    if (!validSlug(slug) || !Number.isInteger(n) || n <= 0) throw new CommandError("invalid", `argument "value": the Go to Pull Request picker answers with owner/name#number`);
    // The user did pick: a record that cannot be read leaves the title empty, and fails nothing.
    let pr: { repoSlug?: string; title?: string } | undefined;
    try {
      pr = world.gh.prDetails.get(slug, n, false).pullRequest;
    } catch {
      pr = undefined;
    }
    const repo = pr?.repoSlug || slug;
    return picked(`the user picked ${repo}#${String(n)}`, { pullRequest: { repo, number: n, title: pr?.title ?? "" } });
  },
});

const filePicker: MockAppDialog = {
  view: "file.goto",
  name: "the Go to File picker",
  shows: "",
  guarded: true,
  pick: true,
  params: (_w, c, a) => {
    pickByName(filePicker, c);
    // The thread of the page or the view that picks; the user's terminal names none.
    const thread = c.activeThreadId;
    if (!thread) throw new CommandError("unavailable", `no thread's checkouts to pick a file from: ${filePicker.name} picks in the thread of the page or the view that asks`, true, { why: "unavailable" });
    return { ...pickParams(a), thread };
  },
  resolve: (world: World, path: string, params: Record<string, string>) => {
    if (!path.startsWith("/")) throw new CommandError("invalid", `argument "value": ${filePicker.name} answers with the file's absolute path`);
    const res = checkouts(world, params.thread ?? "", "");
    const roots = [...res.checkouts.map((c) => c.path ?? ""), res.workspaceDir].filter((r) => r !== "");
    // The innermost checkout that holds it: a workspace's folder may hold the others.
    const worktree = roots.filter((r) => path.startsWith(`${r}/`)).reduce((a, b) => (b.length > a.length ? b : a), "");
    if (!worktree) throw new CommandError("invalid", `argument "value": ${path} is in none of the thread's checkouts`);
    return picked(`the user picked ${path}`, { file: { path, worktree } });
  },
};
appDialog("file.goto", filePicker);
