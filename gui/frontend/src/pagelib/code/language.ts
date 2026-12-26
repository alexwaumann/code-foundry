import { getFiletypeFromFileName, preloadHighlighter } from "@pierre/diffs";
import { SLOT_THEME } from "./slotTheme";

/** Loads the highlighter and the language of `path`, if it has one. One that does not load leaves its text plain. */
export async function loadLanguageOf(path: string): Promise<void> {
  const lang = getFiletypeFromFileName(path);
  if (lang !== "text") await preloadHighlighter({ themes: [SLOT_THEME], langs: [lang] }).catch(() => undefined);
}
