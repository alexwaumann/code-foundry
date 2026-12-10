/**
 * What the theme commands say about the dark and light slots (internal/command/commands_theme.go):
 * the scheme the app shows and the note after a slot set for a scheme it does not show.
 */
import { mockThemeJson } from "./theme";

/** themeShowing: appearance.theme when dark or light; for system, what the window published ("" while unknown). */
export function themeShowing(pref: string): string {
  if (pref === "dark" || pref === "light") return pref;
  const f = mockThemeJson();
  return f.published ? f.scheme : "";
}

/** themeSchemeNote: what follows a slot set for a scheme the app does not show now; "" when it shows. */
export function themeSchemeNote(pref: string, shows: string, scheme: string): string {
  if (shows === scheme) return "";
  if (pref === "system" && shows === "") return `; the scheme is system (the Mac's appearance decides), so it shows while the Mac is ${scheme}`;
  if (pref === "system") return `; the scheme is system, currently ${shows}, so nothing changes on screen until the Mac is ${scheme} (theme set-scheme ${scheme} switches the app)`;
  return `; the scheme is ${pref}, so nothing changes on screen until it is ${scheme} (theme set-scheme ${scheme} switches it)`;
}
