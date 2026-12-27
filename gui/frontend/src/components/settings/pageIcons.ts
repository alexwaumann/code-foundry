import type { ComponentType } from "react";
import { Bell, GitBranch, Keyboard, Mic, Palette, PanelsTopLeft, SlidersHorizontal, Wrench, type LucideIcon } from "lucide-react";
import { guiPages } from "./guiPages";

type PageIcon = LucideIcon | ComponentType<{ className?: string }>;

const icons: Partial<Record<string, PageIcon>> = {
  general: SlidersHorizontal,
  appearance: Palette,
  layout: PanelsTopLeft,
  notifications: Bell,
  dictation: Mic,
  source: GitBranch,
  keybindings: Keyboard,
  advanced: Wrench,
  ...Object.fromEntries(guiPages.map((g) => [g.page.id, g.icon])),
};

/** The nav's icon per page id; a page without one gets a generic gear. */
export const pageIcons: Readonly<Partial<Record<string, PageIcon>>> = icons;

/**
 * Adds the icon of a page that a feature of its own owns (Ember's flame), when the feature's module
 * loads, so that the settings do not import the feature. A second registration of a page replaces the first.
 */
export function registerPageIcon(page: string, icon: PageIcon): void {
  icons[page] = icon;
}
