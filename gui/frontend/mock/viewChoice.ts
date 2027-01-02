/**
 * What settings.set says of a view's setting set to a surface that no installed plugin offers for
 * that view (internal/command/settings_view_choice.go, viewChoiceRefusal).
 */
import { viewRoles } from "../src/api/viewRoles";
import { CommandError } from "./errors";
import type { World } from "./world";

export function refuseViewChoice(world: World, key: string, value: string | undefined): void {
  if (!value) return;
  const role = Object.entries(viewRoles).find(([, r]) => r.setting === key);
  if (!role) return;
  const [roleName, { title }] = role;
  const name = value.replace(/^plugin\./, "").split(".")[0] ?? "";
  const choices: string[] = [];
  let installed = false;
  for (const p of world.plugins.list()) {
    installed ||= p.name === name;
    for (const s of p.surfaces ?? []) {
      if ((s.provides !== roleName && s.builtInFor !== roleName) || !s.kind) continue;
      if (s.kind === value) return;
      choices.push(s.kind);
    }
  }
  let instead = `\`code-foundry settings reset ${key}\` puts the built-in back`;
  if (choices.length > 0) instead = `choose ${choices.join(" or ")}, or ${instead}`;
  if (!installed) throw new CommandError("invalid", `${key}: no plugin ${name} is installed; ${instead}`);
  throw new CommandError("invalid", `${key}: ${name} offers no view for “${title}”; ${instead}`);
}
