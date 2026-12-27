import { fileTabOf } from "./artifactApps";
import { diffTabOf, markParams } from "./diffShow";
import type { World } from "./world";

/** Where a navigation leads (internal/store/plugin navigate.go): what the page gets of a tab
 * that has opened, or the question that the window asks. */
export interface Destination {
  data?: { existing: boolean; focused: boolean };
  /** The tab that took the user's focus, and the layout's revision with it there: the window's alone. */
  opened?: { tab: string; rev: number };
  question?: { title: string; message: string; label: string; tone: string }
    | { thread: { repo: string; number: number; operation: string; task: string } };
}

/** The arguments of an action or a navigation, which are plain values. */
export type Args = Record<string, string | number | boolean | undefined>;

// The mock has no plugin's page: a trusted file's tab has no thread. own is the tab of the page
// that asks, where a tab of the same identity is used (layout.OpenSurface.Own).
function openTab(world: World, kind: string, title: string, params: Record<string, string>, into: { merge?: boolean; own?: string } = {}): Destination {
  const { result, rev } = world.layout.apply({ op: "open_surface", tab: { id: "", kind, title, params }, focus: true, user: false, ...into });
  return { data: { existing: !!result.existing, focused: true }, ...(result.tab && { opened: { tab: result.tab, rev } }) };
}

const target = ({ repo, number }: Args) => ({ slug: String(repo), number: String(number) });
const toThread = (operation: string) => (_world: World, a: Args): Destination =>
  ({ question: { thread: { repo: String(a.repo), number: Number(a.number), operation, task: String(a.kind ?? "") } } });

// file.open declares no result: the page hears that the file has opened, and no more.
function openFile(world: World, a: Args, own: string): Destination {
  const { title, params } = fileTabOf(world, a);
  const { opened } = openTab(world, "file", title, params, own ? { own } : {});
  return opened ? { opened } : {};
}

function showDiff(world: World, a: Args): Destination {
  if (a.repo) {
    const path = (a.path as unknown as string[] | undefined)?.[0];
    // IntoTab: a param left "" takes the open tab's away.
    return openTab(world, "prdiff", "Diff #" + String(a.number), { ...target(a), ...(path ? { path, seq: String(Date.now()), ...markParams(a) } : {}) }, { merge: true });
  }
  const { title, params } = diffTabOf(world, a);
  return openTab(world, "diff", title, params, { merge: true });
}

/** What answers each navigation (internal/pageop file_open.go, diff_open.go, pr_navigation.go). */
export const navigations: Readonly<Record<string, (world: World, args: Args, own: string) => Destination>> = {
  "file.open": openFile,
  "diff.open": showDiff,
  "pr.open": (world, a) => openTab(world, "pullrequest", "#" + String(a.number), target(a)),
  "thread.pr.link": toThread("link"),
  "pr.task": toThread("task"),
};
