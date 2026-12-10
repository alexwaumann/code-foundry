/**
 * ProjectService.Rename (and the project.rename command's run, mock/areas/projects.ts), as
 * internal/store/project/rename.go: the new name follows the daemon's rules
 * (src/lib/projectName.ts). Only the name changes.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { goQuote } from "./invoke";

/** What World offers this module (mock/world.ts). */
export interface RenameWorld {
  projectList(): { id: string; name: string; path: string }[];
  /** Sets the name and publishes projectUpdated. */
  setProjectName(id: string, name: string): void;
}

/** ProjectService.Rename and project.rename (whose ref Invoke resolved to an id): the store's Rename, by id. */
export function renameProjectIn(world: RenameWorld, id: string, name: string): { id: string; name: string } {
  const all = world.projectList();
  const p = all.find((x) => x.id === id);
  if (!p) throw new ConnectError(`not found: no project ${goQuote(id)}`, Code.NotFound);
  const n = checkName(all, id, name);
  if (p.name !== n) world.setProjectName(id, n);
  return { id, name: n };
}

/** The store's CheckName (internal/store/project/rename.go): the trimmed NFC name, or its refusal. */
function checkName(all: readonly { id: string; name: string; path: string }[], id: string, name: string): string {
  const n = name.trim().normalize("NFC");
  const invalid = (msg: string) => new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
  if (n === "") throw invalid("a project name is required");
  // Go's unicode.IsControl: C0, DEL and C1 (all in the BMP, so code units will do).
  const control = Array.from({ length: n.length }, (_, i) => n.charCodeAt(i)).some((c) => c < 0x20 || (c >= 0x7f && c < 0xa0));
  if (new TextEncoder().encode(n).length > 100 || control) throw invalid("a project name must be one line of at most 100 bytes");
  if (/[/,]/.test(n) || n === "~") throw invalid("a project name may not contain / or , (or be ~): refs read those as paths and lists");
  if (n.toLowerCase() === "workspace") throw invalid(`${goQuote(n)} is reserved (it names a workspace's folder as a thread's primary)`);
  for (const o of all) {
    if (o.id === id) continue;
    if (o.id.toLowerCase() === n.toLowerCase()) throw invalid(`${goQuote(n)} is the id of project ${o.name}; pick another name`);
    if (o.name.normalize("NFC").toLowerCase() === n.toLowerCase()) {
      throw new ConnectError(`failed precondition: project ${o.path} (${o.id}) is already named ${goQuote(o.name)}; project names must be unique to be used as refs`, Code.FailedPrecondition);
    }
  }
  return n;
}
