/** The Skills page's dialogs (./RegistriesDialog.tsx), over the page. */
import { defineDialog } from "@/lib/openDialog";
import { RegistriesDialog } from "./RegistriesDialog";

/** The marketplaces Claude Code knows, as last read, with Refresh. */
export const SkillMarketplaces = defineDialog(RegistriesDialog);
