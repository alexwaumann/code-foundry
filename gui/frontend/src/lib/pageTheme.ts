import type { PublishedTheme } from "@/api/ui";

/**
 * <html> with a published theme's resolved slots, id and scheme, as lib/theme.ts
 * syncDocumentScheme sets them in the app: for a page of ours that does not run the theme
 * engine (the shot page, the picker of recent dictations).
 */
export function setPageTheme(theme: PublishedTheme): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.vars)) root.style.setProperty(name, value);
  root.dataset.theme = theme.id;
  root.classList.toggle("dark", theme.scheme === "dark");
  root.style.colorScheme = theme.scheme;
}
