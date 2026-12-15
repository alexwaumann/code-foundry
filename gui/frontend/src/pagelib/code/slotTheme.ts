/**
 * The code theme whose colours are the app theme's slots as custom properties, read where the
 * code is drawn: another theme, dark or light, repaints the rows on screen without
 * highlighting a line again. A plugin page's code uses it, and the app's large files
 * (components/code/LargeFile.tsx); both have the slots on their root element.
 */
import { registerCustomTheme } from "@pierre/diffs";
import { CODE_SHADOW_CSS } from "@/components/code/codeCss";
import { shikiTheme } from "@/lib/codeScopes";

export const SLOT_THEME = "cf-page";

const theme = shikiTheme(SLOT_THEME, "dark", (slot) => `var(${slot})`);
registerCustomTheme(SLOT_THEME, () => Promise.resolve(theme));

/** The scheme, dark or light, is on the root element too. */
export const SLOT_SCHEME_CSS = ":host { color-scheme: inherit; }";
export const SLOT_SHADOW_CSS = `${CODE_SHADOW_CSS}\n${SLOT_SCHEME_CSS}`;
