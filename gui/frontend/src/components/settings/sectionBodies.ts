import type { ComponentType } from "react";
import type { SettingSectionView } from "@/api/settings";
import { IncludeIgnoredSection } from "./IncludeIgnoredSettings";
import type { SectionFields } from "./model";
import { SnoozeEventsSection } from "./SnoozeEventsSettings";

/**
 * Sections drawn by a component of their own in place of their field rows, by
 * "<page>/<section>": a section that is one setting shaped as a list, headed by the
 * setting (General › Files: files.include_ignored's patterns; General › Events in “Until event”:
 * threads.snooze_events' checkboxes). The search still finds the
 * field and shows its row (with its key editor).
 */
export const sectionBodies: Readonly<Partial<Record<string, ComponentType<{ section: SectionFields }>>>> = {
  "general/files": IncludeIgnoredSection,
  // threads.snooze_events as checkboxes.
  "general/until-event": SnoozeEventsSection,
};

/** A final section with no settings-file fields. Search opens its page at the section. */
export interface PageEnd extends SettingSectionView {
  component: ComponentType<{ section: SettingSectionView }>;
}

const ends: Partial<Record<string, PageEnd>> = {};
export const pageEnds: Readonly<Partial<Record<string, PageEnd>>> = ends;

/**
 * Adds a page's final section, from the feature that owns the page (Reset Ember), when its module
 * loads. A second registration of a page replaces the first (a module loaded again in a test).
 */
export function registerPageEnd(page: string, end: PageEnd): void {
  ends[page] = end;
}
