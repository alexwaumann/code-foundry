/**
 * The Plugins page's dialogs, as a row's menu or the page's opens them (./UninstallDialog.tsx,
 * ./CopyPluginDialog.tsx, ./LogsDialog.tsx, ./RegistriesDialog.tsx): each one at a time, over the page.
 */
import { defineDialog } from "@/lib/openDialog";
import { CopyPluginDialog } from "./CopyPluginDialog";
import { LogsDialog } from "./LogsDialog";
import { RegistriesDialog } from "./RegistriesDialog";
import { UninstallDialog } from "./UninstallDialog";

/** Uninstall, with the choice to delete the plugin's data too; it runs the command itself. */
export const UninstallPlugin = defineDialog(UninstallDialog);

/** An editable copy of a bundled plugin: answers with the copy's name. */
export const CopyPlugin = defineDialog(CopyPluginDialog);

/** The tail of a plugin's log, read again while it shows. */
export const PluginLogs = defineDialog(LogsDialog);

/** The plugins.registries setting as a list, each change saved as it is made. */
export const PluginRegistries = defineDialog(RegistriesDialog);
