/**
 * One kind of tab in the window shell (docs/notes/shell-11-pane-grid.md): what its strip shows and
 * the body its pane mounts. A kind is one file under src/shell/surfaces listed in registry.ts;
 * the pane and its strip look surfaces up by kind and never switch on it.
 */
import type { ComponentType, ReactNode } from "react";
import type { PluginMenuTarget } from "@/api/pluginMenu";
import type { StatusLineKind } from "@/lib/statusLine";
import type { TabEntry } from "@/stores/layout";

export interface ShellSurface {
  /** A layout kind (internal/layout identity.go): thread, diff, file, pullrequest, prs, projects, compose, mcp, gallery, ember.board; plugin kinds are matched by prefix. */
  kind: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /** The tab's name, kept current (a hook): a thread's comes from the thread, looked up by id. */
  useTitle: (tab: TabEntry) => string;
  /**
   * A hook: the title is a thread's name that is not final yet (provisional, or being
   * regenerated), which the strip draws muted and italic as the sidebar does. Only for a kind whose
   * title is a thread's name; false without it.
   */
  useNameProvisional?: (tab: TabEntry) => boolean;
  /**
   * The body. A pane mounts it only while the tab is the pane's active tab, under key={tab.id}:
   * a tab that is not showing holds no stream.
   */
  render: (tab: TabEntry) => ReactNode;
  /** An icon that follows the tab (a terminal's: what runs in it); drawn instead of `icon`. */
  TabIcon?: ComponentType<{ tab: TabEntry; className?: string }>;
  /**
   * The surface's own items of the tab's context menu (ContextMenuItems), before the items every
   * tab's menu ends with (components/shell/PaneTabStrip.tsx TabContextMenu: Close, Close others).
   * `closeOthers` is the Close others item, for a surface with `tabMenuHasClose` to place right
   * after its own Close; null for the others, whose menu places it.
   */
  tabMenu?: (tab: TabEntry, closeOthers: ReactNode) => ReactNode;
  /** Its `tabMenu` lists its own Close (a thread's, a terminal's), and places Close others after it. */
  tabMenuHasClose?: boolean;
  /**
   * Asked as the tab's context menu closes: true when an item put the keyboard somewhere (a
   * tab it opened, a rename field), so the menu must not hand it back to the tab.
   */
  tabMenuKeepsFocus?: (tab: TabEntry) => boolean;
  /**
   * A hook: the thread or the pull request the tab is about. Its context menu then offers that
   * one's plugin actions (Plugins ▸) near its top, before the close items, so a plugin page that
   * stands in for an app view never loses them. Not for a kind whose own `tabMenu` has them (a
   * thread's).
   */
  useMenuTarget?: (tab: TabEntry) => PluginMenuTarget | null;
  /**
   * A kind that can belong to a thread: the noun of the row under the strip of a linked tab
   * ("Diff" of ● thread, components/shell/LinkedRow.tsx) and of the tab's hover.
   */
  linkedNoun?: string;
  /**
   * The right end of the row under a linked tab's strip, beside the link: a terminal's
   * "directory differs · Reset" hint (PR 13). Nothing when absent.
   */
  linkedRowEnd?: (tab: TabEntry) => ReactNode;
  /**
   * A hook: the status of the tab's thread, which its strip marks with a dot on the icon in the
   * status's colour (lib/statusRegistry, as the sidebar row's icon); null for no dot (idle).
   */
  useStatus?: (tab: TabEntry) => StatusLineKind | null;
  /** A hook: the tab holds unsaved work (a File tab editing), which its strip marks with a dot. */
  useUnsaved?: (tab: TabEntry) => boolean;
  /**
   * A chord (keys/chord.ts syntax) pressed inside the tab's pane while it is the active tab,
   * outside text fields, that the window's keymap did not take; true when handled (the pane then
   * prevents the default). components/shell/PaneView.tsx dispatches it.
   */
  onKey?: (chord: string, tab: TabEntry) => boolean;
  /** Asked before the user closes the tab (cmd+w, its ×, its pane); false keeps it open (shell/closeTab.ts). */
  beforeClose?: (tab: TabEntry) => true | Promise<boolean>;
}
