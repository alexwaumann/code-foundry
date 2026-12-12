import type { ComponentType } from "react";
import type { SettingSectionView } from "@/api/settings";
import { EmberResetSection } from "./EmberResetSection";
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
  // threads.snooze_events as checkboxes (docs/notes/snooze-until-event.md).
  "general/until-event": SnoozeEventsSection,
};

/** A final section with no settings-file fields. Search opens its page at the section. */
interface PageEnd extends SettingSectionView {
  component: ComponentType<{ section: SettingSectionView }>;
}

export const pageEnds: Readonly<Partial<Record<string, PageEnd>>> = {
  ember: {
    id: "reset",
    title: "Reset Ember",
    description: "Permanently erase Ember’s private memory and work history, and cancel all follow-ups.",
    keywords: ["clear", "forget", "delete", "archive", "start fresh"],
    component: EmberResetSection,
  },
};
