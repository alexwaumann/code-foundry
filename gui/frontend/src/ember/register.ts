/**
 * What Ember adds to the rest of the app's own lists, so that they do not import Ember: its
 * settings page's icon, its reset at the end of that page, Enable Ember's flame and the worker
 * models' editor. index.ts loads it, so it runs wherever Ember is drawn.
 */
import { registerKeyEditor, registerKeyMark } from "@/components/settings/keyEditors";
import { registerPageIcon } from "@/components/settings/pageIcons";
import { registerPageEnd } from "@/components/settings/sectionBodies";
import { EmberResetSection } from "./settings/EmberResetSection";
import { EnabledFlame, FlameNavIcon } from "./settings/SettingsFlames";
import { WorkerModelsEditor } from "./settings/WorkerModelsEditor";
import { EMBER_ENABLED } from "./stores/ember";

registerPageIcon("ember", FlameNavIcon);
registerPageEnd("ember", {
  id: "reset",
  title: "Reset Ember",
  description: "Permanently erase Ember’s private memory, your chat with it and its work history, and cancel all follow-ups.",
  keywords: ["clear", "forget", "delete", "archive", "start fresh"],
  component: EmberResetSection,
});
registerKeyMark(EMBER_ENABLED, EnabledFlame);
registerKeyEditor("ember.worker_models", WorkerModelsEditor, { tall: true });
