/** What a page has the app open (internal/pageop file_open.go). */
import { worktreeAt } from "./areas/projectGitOps";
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
  const at = worktreeAt(world, path);
  const line = Number(a.line ?? 0), endLine = Number(a.endLine ?? 0);
  return {
    title: name(path),
    params: {
      project: at?.project.id ?? "", base: at?.wt.path ?? folder(path), path,
      ...(line ? { line: String(line), seq: String(Date.now()) } : {}),
      ...(endLine > line ? { endLine: String(endLine) } : {}),
      ...(a.edit ? { edit: "1" } : {}),
    },
  };
}
