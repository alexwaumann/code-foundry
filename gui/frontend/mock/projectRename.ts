/**
 * ProjectService.Rename (and the project.rename command's run, mock/areas/projects.ts), as
 * internal/store/project/rename.go: the new name follows the daemon's rules
 * (src/lib/projectName.ts). Only the name changes.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { goQuote } from "./invoke";
import { projectRenameError } from "../src/lib/projectName";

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
  const n = name.trim().normalize("NFC");
  const why = projectRenameError(n, all.filter((x) => x.id !== id));
  if (why) throw new ConnectError(why, why.startsWith("A project named") ? Code.FailedPrecondition : Code.InvalidArgument);
  if (p.name !== n) world.setProjectName(id, n);
  return { id, name: n };
}
