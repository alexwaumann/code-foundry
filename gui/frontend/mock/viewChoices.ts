import { viewRoles } from "../src/api/viewRoles";
import type { MockSettings } from "./settings";

/**
 * The user turned plugin name off or removed it: every view chosen for it goes back to the
 * built-in, in the settings and so in every window (settings.Store.ForgetPluginViews, through
 * plugin.Options.TurnedOff). The titles of those views; none when it was chosen for none.
 */
export function forgetPluginViews(settings: MockSettings, name: string): string[] {
  const partial: Record<string, string> = {};
  const titles: string[] = [];
  for (const role of Object.values(viewRoles)) {
    if (settings.value(role.setting).startsWith(`plugin.${name}.`)) {
      partial[role.setting] = "";
      titles.push(role.title);
    }
  }
  if (titles.length > 0) settings.update(partial);
  return titles;
}
