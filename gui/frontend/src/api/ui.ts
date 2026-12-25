import { UiIntent_Notify_Level, UiService, type UiIntent } from "@/gen/codefoundry/v1/ui_pb";
import { CallOrigin } from "@/gen/codefoundry/v1/command_pb";
import { EventService } from "@/gen/codefoundry/v1/events_pb";
import { invokeCommand, type UiContextView } from "./command";
import { daemon, invalidateOnTransportError, type DaemonConnection } from "./endpoint";
import { WINDOW } from "./reads";

/** The active theme as the GUI publishes it (UiService.PublishTheme) and frames receive it. */
export interface PublishedTheme {
  id: string;
  scheme: "dark" | "light";
  /** Every resolved slot (`--cf-*`, `--terminal-*`, `--syn-*`, `--sh-*`) to `#rrggbb` / `#rrggbbaa`. */
  vars: Readonly<Record<string, string>>;
}

/**
 * Hands the daemon the active theme, which it serves to pages the model writes as
 * GET /cf/v1/theme.css and /cf/v1/theme.json.
 */
export async function publishTheme(theme: PublishedTheme, conn: DaemonConnection = daemon): Promise<void> {
  try {
    const c = await conn.client(UiService);
    await c.publishTheme({ id: theme.id, scheme: theme.scheme, vars: { ...theme.vars } });
  } catch (err) {
    invalidateOnTransportError(err, conn);
    throw err;
  }
}

/**
 * The theme as last published (UiService.GetTheme), for a window that does not run the
 * theme engine (the shot page): GitHub Dark before the first publish.
 */
export async function getPublishedTheme(conn: DaemonConnection = daemon): Promise<PublishedTheme> {
  try {
    const c = await conn.client(UiService);
    const res = await c.getTheme({});
    return { id: res.id, scheme: res.scheme === "light" ? "light" : "dark", vars: res.vars };
  } catch (err) {
    invalidateOnTransportError(err, conn);
    throw err;
  }
}

/**
 * The GUI's contrast report on one version of a user theme (theme.report): the pairs that fall
 * short and the stale pins.
 */
export interface ThemeReportView {
  id: string;
  /** UserThemeFile.version of the file it was computed on. */
  version: string;
  issues: readonly { slot: string; against: string; label: string; ratio: number; required: number }[];
  stale: readonly { slot: string; pinned: string; basis: string; derived: string }[];
}

/**
 * Hands the daemon the GUI's contrast reports on the user's themes, which theme save and
 * theme check print (the daemon derives no colour).
 */
export async function publishThemeReports(reports: readonly ThemeReportView[], conn: DaemonConnection = daemon): Promise<void> {
  try {
    const json = reports.map((r) => ({ id: r.id, version: r.version, issues: r.issues.map((i) => ({ ...i })), stale: r.stale.map((p) => ({ ...p })) }));
    await invokeCommand("theme.report", WINDOW, { reports: JSON.stringify(json) }, conn);
  } catch (err) {
    invalidateOnTransportError(err, conn);
    throw err;
  }
}

/** A window's sidebar in thread ids (EventService.SetClientState's sidebar_order), which thread.next goes by. */
export interface SidebarOrderView {
  /** The thread rows as if Snoozed and Archived were open; on the rail only Needs you's and Active's. */
  list: readonly string[];
  /** The ones of list that a collapsed Snoozed or Archived shows only while the thread is open. */
  folded: readonly string[];
  /** The waiting round: Ember's thread first while it waits, then Needs you. */
  waiting: readonly string[];
  /** Ember's thread when it heads waiting, else "". */
  ember: string;
  /** The unread threads, the most recent status change first. */
  done: readonly string[];
  /** The thread whose Needs you popup is open, "" for none. */
  popup: string;
  /** The last needs.popup this window carried out (its seq), 0 for none. */
  popupSeq: number;
}

/** Hands the daemon this window's sidebar order; clientId is its events stream's. */
export async function publishSidebarOrder(clientId: string, order: SidebarOrderView, conn: DaemonConnection = daemon): Promise<void> {
  try {
    const c = await conn.client(EventService);
    const sidebarOrder = { ...order, list: [...order.list], folded: [...order.folded], waiting: [...order.waiting], done: [...order.done], popupSeq: BigInt(order.popupSeq) };
    await c.setClientState({ clientId, sidebarOrder }, { timeoutMs: 5_000 });
  } catch (err) {
    invalidateOnTransportError(err, conn);
    throw err;
  }
}

export type NotifyLevel = "success" | "info" | "warning" | "error";

export type UiIntentView =
  | { kind: "focusTerminal"; terminalId: string }
  /**
   * Select a thread. `explicit` (thread.open --focus, an open verb's --focus) selects even
   * a thread hidden from the sidebar, which a non-explicit focusThread leaves alone.
   */
  | { kind: "focusThread"; threadId: string; explicit?: boolean }
  | { kind: "focusProject"; projectId: string; worktreePath: string }
  | { kind: "openPalette"; query: string }
  /**
   * A toast. `link` (a target stores/notifyLinks.ts knows, "settings:memory") is a button
   * on it, worded `linkLabel`; absent when the daemon sent none.
   */
  | {
      kind: "notify";
      level: NotifyLevel;
      title: string;
      body: string;
      link?: string;
      linkLabel?: string;
      /** A second button before the first ("theme-edit:<id>", "Edit"); absent when none. */
      secondaryLink?: string;
      secondaryLinkLabel?: string;
      /** A page id ("themes"): a window showing that page skips the toast (the page shows the change). */
      unlessShowing?: string;
    }
  /**
   * A named view or window action ("settings", "help", "back"). `params` say more for the
   * names that take it (thread.goto --text's search, pane.fullscreen's pane, the dictation hold's
   * phase).
   */
  | { kind: "showView"; name: string; params?: Record<string, string> }
  /**
   * thread.open --agent: select the thread and show one of its own subagent runs read-only;
   * `whenSelected`, the user is not taken there: select nothing, and show it when the thread is next selected.
   */
  | { kind: "showAgentRun"; threadId: string; runId: string; whenSelected: boolean }
  /** thread.open --item: the thread's conversation scrolled to one of its items, where the thread shows. */
  | { kind: "showThreadItem"; threadId: string; itemId: string }
  /** composer.stage: the daemon holds something for the thread's composer, for a window that shows it to take. */
  | { kind: "stageComposer"; threadId: string }
  /**
   * A plugin's host/invoke with confirm "ask": run the command through runCommand, so the
   * daemon's own confirm dialog asks the user. `caller` is who asked ("plugin:hello").
   */
  | { kind: "invokeCommand"; name: string; args: Record<string, string>; context: UiContextView | null; caller: string };

const levelMap: Record<UiIntent_Notify_Level, NotifyLevel> = {
  [UiIntent_Notify_Level.UNSPECIFIED]: "info",
  [UiIntent_Notify_Level.INFO]: "info",
  [UiIntent_Notify_Level.WARNING]: "warning",
  [UiIntent_Notify_Level.ERROR]: "error",
  [UiIntent_Notify_Level.SUCCESS]: "success",
};

export function toUiIntentView(i: UiIntent): UiIntentView | null {
  const e = i.intent;
  switch (e.case) {
    case "focusTerminal":
      return { kind: "focusTerminal", terminalId: e.value.terminalId };
    case "focusThread":
      return e.value.explicit ? { kind: "focusThread", threadId: e.value.threadId, explicit: true } : { kind: "focusThread", threadId: e.value.threadId };
    case "focusProject":
      return { kind: "focusProject", projectId: e.value.projectId, worktreePath: e.value.worktreePath };
    case "openPalette":
      return { kind: "openPalette", query: e.value.query };
    case "notify": {
      const { level, title, body, link, linkLabel, secondaryLink, secondaryLinkLabel, unlessShowing } = e.value;
      return {
        kind: "notify" as const,
        // A level this build does not know (a newer daemon's): info.
        level: (levelMap as Partial<Record<number, NotifyLevel>>)[level] ?? "info",
        title,
        body,
        ...(link ? { link, linkLabel: linkLabel || "Open" } : {}),
        ...(secondaryLink ? { secondaryLink, secondaryLinkLabel: secondaryLinkLabel || "Open" } : {}),
        ...(unlessShowing ? { unlessShowing } : {}),
      };
    }
    case "showView": {
      const { name, params } = e.value;
      return { kind: "showView", name, ...(Object.keys(params).length > 0 ? { params: { ...params } } : {}) };
    }
    case "showAgentRun":
      return { kind: "showAgentRun", threadId: e.value.threadId, runId: e.value.runId, whenSelected: e.value.whenSelected };
    case "showThreadItem":
      return { kind: "showThreadItem", threadId: e.value.threadId, itemId: e.value.itemId };
    case "stageComposer":
      return { kind: "stageComposer", threadId: e.value.threadId };
    case "invokeCommand": {
      const c = e.value.context;
      return {
        kind: "invokeCommand",
        name: e.value.name,
        args: { ...e.value.args },
        context: c
          ? {
              activeTerminalId: c.activeTerminalId,
              activeThreadId: c.activeThreadId,
              activeProjectId: c.activeProjectId,
              activeWorktreePath: c.activeWorktreePath,
              activeView: c.activeView,
              activeWorkspaceId: c.activeWorkspaceId,
              ...(c.origin === CallOrigin.PLUGIN ? { origin: "plugin" as const } : c.origin === CallOrigin.PAGE ? { origin: "page" as const } : {}),
            }
          : null,
        caller: e.value.caller,
      };
    }
    default:
      return null;
  }
}
