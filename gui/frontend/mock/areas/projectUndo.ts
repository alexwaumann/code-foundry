/**
 * The undo of project.rename and project.edit (internal/command/commands_project_undo.go): one
 * part, the field before and after, put back only while the project still stands as the call
 * left it.
 */
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { InvokeOut } from "../gitops";
import { setIncludeIgnoredIn } from "../includeIgnored";
import { renameProjectIn } from "../projectRename";
import { undoPrincipal } from "../undoCaller";
import type { World } from "../world";

/** project.Change: the field of one project that a call changed. */
export interface ProjectChange { project: string; field: "name" | "include-ignored"; before: string[]; after: string[] }

function now(world: World, c: ProjectChange): string[] | undefined {
  const p = world.projects.get(c.project);
  if (!p) return undefined;
  return c.field === "name" ? [p.name] : (p.includeIgnored ?? []);
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** out with the undo of c, recorded for the caller; out as it is when nothing changed. */
export function withProjectUndo(world: World, ctx: UiContext | undefined, command: string, label: string, c: ProjectChange, out: InvokeOut): InvokeOut {
  if (same(c.before, c.after)) return out;
  const undoJson = world.undos.record(undoPrincipal(ctx), command, label, () => {
    const at = now(world, c);
    if (!at) return Promise.resolve({ done: [], refused: [{ part: c.project, code: "not-found", error: "the project was removed since" }] });
    if (same(at, c.before)) return Promise.resolve({ done: [c.project], refused: [] });
    if (!same(at, c.after)) {
      const why = c.field === "name" ? `renamed to “${at.join("")}” since` : "its ignored files to search changed since";
      return Promise.resolve({ done: [], refused: [{ part: c.project, code: "changed", error: why }] });
    }
    if (c.field === "name") renameProjectIn(world, c.project, c.before.join(""));
    else setIncludeIgnoredIn(world, c.project, c.before);
    return Promise.resolve({ done: [c.project], refused: [] });
  });
  return undoJson ? { ...out, undoJson } : out;
}
