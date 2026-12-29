import { createElement } from "react";
import { FileText } from "lucide-react";
import { FileView } from "@/components/files/FileView";
import { useHeld } from "@/stores/fileEdit";
import { confirmCloseFile } from "@/stores/fileRequest";
import { lastTabOf } from "@/stores/filePanel";
import { tabChanges } from "@/shell/host";
import { FILE_KIND, fileOfTab, fileTab } from "./fileTarget";
import { NO_PROJECT_WATCHES, noProjectNow } from "./noProject";
import type { Tab } from "@/shell/host";
import type { SurfaceContext, SurfaceSpec } from "./types";

/**
 * File: one file, drawn by the page of the file view (components/files/FileView.tsx): the
 * built-in or the plugin chosen for it. Tabs are opened from elsewhere (stores/filePanel.ts: the
 * Diff tab's Open file, path chips), one per file: params { project, base, path, line?, endLine?,
 * seq? } (surfaces/fileTarget.ts). F (and the list) bring back the panel's last File tab, so the
 * entry is live only while the panel has one; dimmed otherwise, and hidden for a thread without a
 * project until it has one. A tab whose file has unsaved text that the daemon holds marks it in
 * its strip and asks before it closes (stores/fileRequest.ts confirmCloseFile).
 */
/**
 * The tab as a question about it keys it (fileTab(target).id: the file's path), whatever id the
 * host gave the tab: a File tab's is its path (shell/kinds.ts seamTab).
 */
function editTab(tab: Tab): Tab {
  const target = fileOfTab(tab);
  return target ? { ...tab, id: fileTab(target).id } : tab;
}

export const filesSurface: SurfaceSpec = {
  kind: FILE_KIND,
  title: "File",
  icon: FileText,
  hotkey: "f",
  available: (ctx: SurfaceContext) => (lastTabOf(FILE_KIND, ctx.panelKey) ? "enabled" : noProjectNow(ctx.selection) ? "hidden" : "disabled"),
  watches: [...NO_PROJECT_WATCHES, tabChanges],
  beforeClose: (panelKey, tab) => confirmCloseFile(panelKey, editTab(tab)),
  useUnsaved: (_panelKey, tab) => useHeld(tab.params.path ?? ""),
  waiting: (tab) => (fileOfTab(tab)?.ask ? "A thread asked you to edit this file" : null),
  render: (tab) => {
    const target = fileOfTab(tab);
    return target ? createElement(FileView, { tabId: tab.id, target }) : null;
  },
  openDefault: (ctx) => lastTabOf(FILE_KIND, ctx.panelKey),
};
