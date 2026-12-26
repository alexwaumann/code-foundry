/** What a page has the app open, or another app (internal/pageop file_open.go and apps.go). */
import { GitOpState, type GitOp } from "../src/gen/codefoundry/v1/gitops_pb";
import { openEditorOp, openUrlOp, revealOp, worktreeAt } from "./areas/projectGitOps";
import type { Args } from "./artifactNavigation";
import { CommandError } from "./errors";
import type { MockFiles, PageFile } from "./files";
import { pageRefused } from "./fsRules";
import { resolve } from "./pageFiles";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

function disk(world: World): MockFiles {
  if (!world.files) throw new CommandError("unavailable", "not served");
  return world.files;
}

/** pageop.somethingAt: the file or the folder at path. */
function somethingAt(files: MockFiles, path: string): PageFile {
  const f = files.pageFile(path);
  if (!f.realPath) throw pageReadFailed(`there is nothing at ${path}`, "not-found");
  return f;
}

const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folder = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/** The File tab of file.open. Of a file that no page may read it says nothing, not even that it is not there. */
export function fileTabOf(world: World, a: Args): { title: string; params: Record<string, string> } {
  const path = resolve(a);
  const files = disk(world);
  if (!pageRefused(path) && !pageRefused(files.realOf(path)) && somethingAt(files, path).isDir) throw pageReadRefused(`${path} is a folder`);
  // As the command file.open --look has it (internal/command htmlFile).
  if (a.look && !/\.html?$/i.test(path)) {
    throw pageReadRefused(`${path} is not an .html or .htm file: the app shows only an HTML page as it is itself, and how any other file looks, Markdown too, is the business of the viewer chosen for files`);
  }
  const at = worktreeAt(world, path);
  const line = Number(a.line ?? 0), endLine = Number(a.endLine ?? 0);
  return {
    title: name(path),
    params: {
      project: at?.project.id ?? "", base: at?.wt.path ?? folder(path), path,
      ...(line ? { line: String(line), seq: String(Date.now()) } : {}),
      ...(endLine > line ? { endLine: String(endLine) } : {}),
      ...(a.edit ? { edit: "1" } : {}),
      // An open tab of the file changes its look alone (layout reopenFile).
      ...(a.look ? { look: String(a.look) } : {}),
    },
  };
}

/**
 * pageop.inWorkspace: a workspace's folder is the base, by its id or name, checked as a path is. With no path the
 * folder itself opens, also the one the app keeps for a workspace without a root, which no page may read: the page
 * names nothing in it. The mock keeps every workspace's folder, so it is always there.
 */
function inWorkspace(world: World, a: Args): Args | [folder: string, file: string] {
  const ref = String(a.workspace ?? "").trim();
  if (!ref) return a;
  const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  if (!w) throw pageReadFailed(`no workspace is ${ref}`, "not-found");
  if (!a.path && !w.rootPath) return [world.workspaceDirOf(w), ""];
  const dir = world.workspaceDirOf(w);
  return a.path ? { path: a.path, base: dir } : { path: dir };
}

/** pageop.openOptions: the folder that the app is given, and the file in it if it is one. */
function target(world: World, a: Args): [folder: string, file: string] {
  const at = inWorkspace(world, a);
  if (Array.isArray(at)) return at;
  const { path, isDir } = somethingAt(disk(world), resolve(at));
  return isDir ? [path, ""] : [worktreeAt(world, path)?.wt.path ?? folder(path), path];
}

/** pageop.launched. */
async function launched(launch: Promise<GitOp>): Promise<void> {
  const op = await launch;
  if (op.state !== GitOpState.SUCCEEDED) throw pageReadFailed(`${op.title} failed: ${op.summary}`);
}

/** The actions that open another app. */
export const launches: Readonly<Record<string, (world: World, args: Args) => Promise<void>>> = {
  "file.open-in": (world, a) => a.app === "com.apple.finder"
    ? launched(revealOp(world, ...target(world, a)))
    : launched(openEditorOp(world, ...target(world, a), Number(a.line ?? 0), String(a.app ?? ""))),
  "url.open": (world, a) => launched(openUrlOp(world, new URL(String(a.url)).href)),
};
