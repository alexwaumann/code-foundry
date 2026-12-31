/**
 * Window-level views that are not selections: the settings and themes sheet (one modal
 * over the window showing Settings or Themes), the usage sheet (at most one of the three is
 * open) and the help overlay. None replaces the content area: the window stays laid out under
 * them. Opened by settings.open / help.open (their chords are presented locally, see
 * keys/bindings.ts) or by a UiIntent.ShowView from the daemon. The window's own settings and
 * usage keys and buttons toggle (toggleView); a ShowView only shows.
 */
import { dismissNotice, notify } from "@/lib/notify";
import { create } from "zustand";
import { useUiStore } from "./ui";
import { parsePluginView, showPluginView } from "./pluginPanel";
import { leaveSubagent } from "./subagentView";
import { closeNeedsPopup, openNeedsPopup, popupDismissals } from "./needs";
import { carriedOutPopup } from "./sidebarReport";
import { presentPromptHistory } from "./historyComposers";
import { presentFileFinder } from "./fileFinder";
import { presentSearch } from "./threadSearch";
import { presentGotoThread } from "./gotoThread";
import { presentGotoPullRequest } from "./gotoPullRequest";
import { paletteOpen, pickForCaller } from "./gotoPick";
import { presentPageFind } from "./pageFind";
import { presentTerminalFind } from "@/stores/terminalFind";
import { presentThreadFind } from "./threadFind";
import { presentDictationHold, presentDictationToggle } from "./dictation";
import { setAddingTerm } from "./dictationVocabulary";
import { openAddProject, useAddProjectStore, type AddProjectTab } from "./addProject";
import { openNewWorkspaceDialog, useNewWorkspaceDialogStore } from "./workspaceActions";
import { openActionEditor, useActionDialogStore, type GivenAction } from "./actionDialog";
import { closeAsked, openAsked } from "./askedDialog";
import { showQuestion } from "./pluginQuestion";
import { openPrThreadDialog, prThreadIntent, usePrThreadDialogStore } from "./prThreadDialog";
import { givenVisibility, openPublishDialog, usePublishDialogStore } from "./publish";
import { ACTION_ICONS } from "@/api/actions";
import { moveQuery, openThreadPicker, threadPickerOpen, whyNoThreadPicker } from "./movePicker";
import { openSnoozeDialogFor, useSnoozeDialogStore } from "./snoozeDialog";
import { openRemoveSpaceDialog, useRemoveSpaceDialogStore } from "./removeSpaceDialog";
import { openAskedRemoveWorktree, useRemoveWorktreeStore } from "./removeWorktree";
import { openAskedCleanup, useCleanupWorktreesStore } from "./cleanupWorktrees";
import { presentAskedMerge } from "./mergeDialog";
import { presentAskedReview } from "./reviewDialog";
import { presentAskedComment } from "./commentDialog";
import { presentAskedRequestReview } from "./requestReviewDialog";
import { pickToComment, pickToMerge, pickToRequestReview, pickToReview, presentPick } from "./prPick";
import { pickThreadToLink, pickToLink } from "./prLink";
import { prRefOf } from "@/surfaces/pullrequestTarget";
import { isActingWindow } from "./windowFocus";
import { previewTheme, resetThemePicker, setPickerQuery, setPickerSlot, useThemePickerStore, whenTheme, type ThemeSlot } from "./themePicker";
import { afterLeavingEditor, editorBack, editorDirty, leaveEditor, startEditing, stopEditing, syncFromDisk, useThemeEditorStore } from "./themeEditor";
import { themeById } from "@/themes";
import { focusSetting } from "@/components/settings/focus";
import { canStepFocusNow, stepFocus } from "./focusHistory";
import { shellDrawn, useShellViewStore } from "./shellView";
import { presentFullscreen } from "@/shell/fullscreen";
import { answerSaveDialog } from "./saveDialog";

interface ViewsState {
  settingsOpen: boolean;
  /**
   * The settings page's current page (SettingPageView.id). Opening settings lands on
   * General; coming back from the Themes page keeps the page it was opened from.
   */
  settingsPage: string;
  /**
   * The Usage page (usage.open), shown in its own sheet. Never open with settings or
   * themes.
   */
  usageOpen: boolean;
  /**
   * The Themes page (theme.open), shown in the settings sheet in place of Settings.
   * Never open with settings or usage.
   */
  themesOpen: boolean;
  helpOpen: boolean;
  /** The help overlay's tab. Opening it lands on the guide unless a caller asks for the shortcuts. */
  helpTab: HelpTab;
}

/** The help overlay's tabs: the getting started guide (docs/GETTING-STARTED.md) and the keyboard shortcuts. */
export type HelpTab = "guide" | "shortcuts";

/** The settings page opening on: General. */
export const SETTINGS_FIRST_PAGE = "general";

export const useViewsStore = create<ViewsState>()(() => ({
  settingsOpen: false,
  settingsPage: SETTINGS_FIRST_PAGE,
  usageOpen: false,
  themesOpen: false,
  helpOpen: false,
  helpTab: "guide",
}));

/** The settings and themes sheet is up (showing Settings or Themes). */
export function selectSheetOpen(s: ViewsState): boolean {
  return s.settingsOpen || s.themesOpen;
}

/** Settings, Themes or Usage is up: none of them is a selection. */
export function selectAnyViewOpen(s: ViewsState): boolean {
  return selectSheetOpen(s) || s.usageOpen;
}

function anyViewOpen(): boolean {
  return selectAnyViewOpen(useViewsStore.getState());
}

/**
 * The window's own settings and usage keys and sidebar buttons (keys/bindings.ts): a
 * toggle, closing the page that is already open (for settings, the sheet, whether it
 * shows Settings or Themes). The daemon's ShowView only shows (showView), since "Show
 * the Usage page" from the CLI or a thread must not close it.
 */
export function toggleView(name: "settings" | "usage"): boolean {
  const v = useViewsStore.getState();
  if (name === "settings" && selectSheetOpen(v)) closeSheet();
  else if (name === "usage" && v.usageOpen) closeUsage();
  else return showView(name);
  return true;
}

/**
 * Shows a named view (UiIntent.ShowView.name). Returns false for an unknown name. Pages
 * only show: one already open stays (toggleView is the window's own toggle). `params`
 * pick the page: help.open shortcuts, project.open --project or --workspace (that one's page on Projects).
 */
export function showView(name: string, params?: Readonly<Record<string, string>>): boolean {
  // theme.open <theme>: the Themes page in edit mode on one of the user's themes.
  if (name.startsWith(THEME_EDIT_VIEW)) {
    void openThemeEditor(name.slice(THEME_EDIT_VIEW.length));
    return true;
  }
  // settings.open --page: the settings page on that page (the daemon checked the id); with
  // --setting, that setting's row brought into view and focused.
  if (name.startsWith(SETTINGS_PAGE_VIEW)) {
    const page = name.slice(SETTINGS_PAGE_VIEW.length);
    const setting = params?.[SETTING_PARAM];
    if (setting) openSettingAt(page, setting);
    else openSettingsPage(page);
    return true;
  }
  switch (name) {
    case "settings":
      // Already open: stays on the page it shows.
      if (!useViewsStore.getState().settingsOpen) {
        setPages({ settingsOpen: true, settingsPage: SETTINGS_FIRST_PAGE, usageOpen: false, themesOpen: false, helpOpen: false });
      }
      return true;
    case "usage":
      setPages({ usageOpen: true, settingsOpen: false, themesOpen: false, helpOpen: false });
      return true;
    case "themes":
    case "themes.dark":
    case "themes.light":
      // theme.open: opens (not a toggle; Esc and × close it), or moves the open page to
      // the slot asked for. Opened from a Settings row, closing goes back to Settings.
      openThemes(name === "themes" ? undefined : name === "themes.dark" ? "dark" : "light");
      return true;
    case "help":
      openHelp(params?.page === "shortcuts" ? "shortcuts" : "guide");
      return true;
    case "agent.up":
      // thread.agent.up from the CLI: out of the subagent view, back to its thread.
      leaveSubagent();
      return true;
    case "back":
      // view.back: the selection before this one in the window's history.
      historyCommand(-1);
      return true;
    case "forward":
      // view.forward: the selection after this one, after going back.
      historyCommand(1);
      return true;
    case "needs.popup": {
      // thread.next waiting: the daemon chose the thread whose Needs you popup opens (none: the
      // one open closes, as Ember's chat opened); seq goes back in this window's next report.
      // A popup this window pressed for stays shut when the user closed one since (an Escape
      // right after the key): dismissed is how many were closed at the press.
      const thread = params?.thread ?? "";
      const closedSince = params?.dismissed !== undefined && Number(params.dismissed) !== popupDismissals();
      if (thread && !closedSince) openNeedsPopup(thread);
      else if (!thread) closeNeedsPopup();
      carriedOutPopup(Number(params?.seq ?? 0));
      return true;
    }
    case "pane.fullscreen":
      // pane.fullscreen: the shell window's full screen pane (shell/fullscreen.ts); the classic window has none.
      return !shellDrawn() || presentFullscreen(params);
    case "notification.toast.close":
      // A page's toast whose post stopped waiting (a press in another window, its caller gone):
      // its button would answer no one, so it goes everywhere.
      if (params?.toast) dismissNotice(params.toast);
      return true;
    case "composer.history":
      // composer.history: the focused composer's Previous prompts, else the palette's.
      return presentPromptHistory();
    case "file.save-as":
      // file.write --save-as: the Mac's save dialog, in the one window that the daemon named.
      void answerSaveDialog(params);
      return true;
    case "file.goto":
      if (params?.pick === "true") {
        // file.goto with pick: the finder over the caller's thread, whose Enter answers the caller.
        openAsked(params, paletteOpen, (asked) => pickForCaller("file", params, asked));
        return true;
      }
      // file.goto: the palette's file finder over the selected thread (nothing on a page), with --text in its Text mode.
      return presentFileFinder(params?.text === "true" ? "text" : "files", params?.query);
    case "thread.find":
      // thread.find: the find bar of the thread in the content pane (nothing on a page).
      return presentThreadFind("open");
    case "thread.find.next":
      return presentThreadFind("next");
    case "thread.find.previous":
      return presentThreadFind("previous");
    case "view.find": {
      // view.find: the find bar of the terminal with the keyboard, else of the one on screen, or a
      // step through its matches; of a File tab, its page's (page.find).
      const step = params?.to === "next" || params?.to === "previous" ? params.to : "open";
      return params?.in === "file" ? presentPageFind(step) : presentTerminalFind(step);
    }
    case "page.find":
      // page.find: the find bar of the plugin's page with the keyboard, else of the one on screen.
      return presentPageFind("open");
    case "page.find.next":
      return presentPageFind("next");
    case "page.find.previous":
      return presentPageFind("previous");
    case "thread.goto.text":
      // thread.goto --text: the palette's Find dialog over every thread, whatever the window
      // shows, on the agent search in `id` when it names one, else on `query`.
      return presentSearch(params?.id, params?.query);
    case "thread.goto":
      if (params?.pick === "true") {
        // thread.goto with pick: Go to Thread, whose Enter answers the caller. The user's palette,
        // open for anything, is busy: a pick never takes it over.
        openAsked(params, paletteOpen, (asked) => pickForCaller("thread", params, asked));
        return true;
      }
      // thread.goto: the palette's Go to Thread page, whatever the window shows.
      return presentGotoThread(params?.query);
    case "pr.goto":
      if (params?.pick === "true") {
        openAsked(params, paletteOpen, (asked) => pickForCaller("pull request", params, asked));
        return true;
      }
      // pr.goto: the palette's Go to Pull Request page, whatever the window shows.
      return presentGotoPullRequest();
    case "project.add": {
      // project.add with ask: the Add Project dialog on the tab asked for (with a repository, the
      // GitHub tab on it), which leaves the window where it is once the project is added. A
      // caller that waits names the one window that shows it (stores/askedDialog).
      const tab: AddProjectTab = params?.tab === "github" || params?.tab === "new" ? params.tab : "local";
      const repo = tab === "github" ? params?.repo : undefined;
      openAsked(params, () => useAddProjectStore.getState().open, (asked) => {
        openAddProject(tab, { stay: true, ...(asked && { asked }), ...(repo && { repo }) });
        return null;
      });
      return true;
    }
    case "project.publish":
      // project.publish with ask: the publish dialog for its project, with what the call gave.
      openAsked(params, () => usePublishDialogStore.getState().open, (asked) =>
        openPublishDialog(params?.project ?? "", { owner: params?.owner, name: params?.name, visibility: givenVisibility(params?.visibility) }, asked)
          ? null
          : "the window does not list that project yet",
      );
      return true;
    case "workspace.new":
      // workspace.new with ask: the New Workspace dialog, with what the call gave.
      openAsked(params, () => useNewWorkspaceDialogStore.getState().open, (asked) => {
        openNewWorkspaceDialog({ name: params?.name, projects: params?.projects }, asked);
        return null;
      });
      return true;
    case "action.add":
    case "action.edit": {
      // action.add or action.edit with ask: the action editor, with what the call gave.
      const projectId = params?.project ?? "";
      const actionId = params?.action ?? "";
      const given = givenAction(params);
      openAsked(params, () => useActionDialogStore.getState().editor !== null, (asked) => {
        // The daemon names both; a ShowView without them is no ask that the editor can take.
        if (!projectId || (name === "action.edit" && !actionId)) return "the call named no project or action for the editor";
        openActionEditor(name === "action.add" ? { mode: "new", projectId, from: "projects", given } : { mode: "edit", actionId, projectId, from: "projects", given }, asked);
        return null;
      });
      return true;
    }
    case "pr.task": {
      // pr.task with ask: the dialog that asks which thread the pull request is for, or for ask
      // the question, for the thread of the caller's context.
      const intent = prThreadIntent(params);
      openAsked(params, () => usePrThreadDialogStore.getState().intent !== null, (asked) => {
        if (!intent) return "the call named no pull request or kind for the dialog";
        openPrThreadDialog(intent, params?.thread || null, asked);
        return null;
      });
      return true;
    }
    case "dialog.close":
      // The caller of an ask or a question went before the user answered: its dialog closes.
      closeAsked(params);
      return true;
    case "dialog.show":
      // A plugin's question, which this window shows when the daemon names it.
      showQuestion(params);
      return true;
    case "thread.move": {
      // thread.move with ask: the move picker under that thread's crumb (the window selects it),
      // or Run In for a thread with a project, filtered on the project the call gave.
      const id = params?.thread ?? "";
      openAsked(params, threadPickerOpen, (asked) => (openThreadPicker(id, { query: moveQuery(params?.project), asked }) ? null : whyNoThreadPicker(id)));
      return true;
    }
    case "thread.snooze": {
      // thread.snooze with ask: the Snooze dialog for the threads, on the time the call gave.
      const ids = (params?.thread ?? "").split(",").filter(Boolean);
      const at = Number(params?.at ?? "");
      openAsked(params, () => useSnoozeDialogStore.getState().open, (asked) =>
        openSnoozeDialogFor(ids, { ...(at > 0 && { untilMs: at }), asked }) ? null : "the call named no thread to snooze",
      );
      return true;
    }
    case "pr.merge":
      // pr.merge with ask: the app's merge dialog for the pull request the call names.
      presentAskedMerge(params);
      return true;
    case "pr.review":
      // pr.review with ask: the app's review dialog for the pull request the call names.
      presentAskedReview(params);
      return true;
    case "pr.comment":
      // pr.comment with ask: the app's comment dialog for the pull request the call names.
      presentAskedComment(params);
      return true;
    case "pr.request-review":
      // pr.request-review with ask: the app's Request a Review dialog for the pull request the call names.
      presentAskedRequestReview(params);
      return true;
    case "pr.merge.pick":
      // The window's own, which its presenter shows without a round trip.
      return presentPick(pickToMerge);
    case "pr.review.pick":
      return presentPick(pickToReview);
    case "pr.comment.pick":
      return presentPick(pickToComment);
    case "thread.pr.link": {
      // thread.pr.link with ask: Go to Thread as the pick of the thread to link the pull request
      // to, as the palette's row has. The user's palette, open for anything, is busy.
      const pr = prRefOf(`${params?.repo ?? ""}#${params?.number ?? ""}`);
      openAsked(params, paletteOpen, (asked) => {
        if (!pr) return "the call named no pull request to link";
        pickThreadToLink(pr, asked);
        return null;
      });
      return true;
    }
    case "thread.pr.link.pick":
      return presentPick(pickToLink);
    case "pr.request-review.pick":
      return presentPick(pickToRequestReview);
    case "space.remove": {
      // space.remove with ask: the Remove Space dialog, on what the call gave for its threads.
      const spaceId = params?.space ?? "";
      openAsked(params, () => useRemoveSpaceDialogStore.getState().spaceId !== "", (asked) =>
        openRemoveSpaceDialog(spaceId, { ...(params?.to && { to: params.to }), ...(params?.archive === "true" && { archive: true }), asked })
          ? null
          : "the window does not have that space yet",
      );
      return true;
    }
    case "worktree.delete":
      // worktree.delete with ask: the Remove Worktree dialog, on the worktree the call gave.
      openAsked(params, () => useRemoveWorktreeStore.getState().pending !== null, (asked) =>
        openAskedRemoveWorktree(
          { projectId: params?.project ?? "", path: params?.worktree ?? "", deleteBranch: params?.["delete-branch"] === "true", force: params?.force === "true" },
          asked,
        )
          ? null
          : "the window does not have that worktree yet",
      );
      return true;
    case "worktree.cleanup":
      // worktree.cleanup with ask: the Clean Up Worktrees dialog, on the worktrees the call picked.
      openAsked(params, () => useCleanupWorktreesStore.getState().pending !== null, (asked) =>
        openAskedCleanup(params?.project ?? "", (params?.worktree ?? "").split("\n").filter(Boolean), asked) ? null : "the window does not have those worktrees yet",
      );
      return true;
    case "dictation.toggle":
      // dictation.toggle from the CLI: the focused composer's dictation, else the content pane's.
      return presentDictationToggle();
    case "dictation.hold-key":
      // The host's hold key, with Code Foundry in front and a composer to take it.
      return presentDictationHold(params?.phase);
    case "dictation.vocabulary.add":
      // dictation.vocabulary.add without a term: the add form, in one window (as thread.move).
      void isActingWindow().then((acts) => {
        if (!acts) return;
        setAddingTerm(true);
        openSettingsPage("dictation");
      });
      return true;
    case "dictation.allow":
      // For the host, which follows the intents too: a grant is asked for by the process that needs it.
      return true;
    default:
      // A plugin surface's show command (stores/pluginPanel.ts): a sheet would cover the panel.
      if (parsePluginView(name)) {
        if (!editingThemes()) {
          useViewsStore.setState({ settingsOpen: false, usageOpen: false, themesOpen: false, helpOpen: false });
          return showPluginView(name);
        }
        setPages({ settingsOpen: false, usageOpen: false, themesOpen: false, helpOpen: false }, () => void showPluginView(name));
        return true;
      }
      // The Pull Requests and Projects pages are tabs: pr.dashboard.open and project.open open
      // them in the layout and send nothing.
      return false;
  }
}

/**
 * view.back (-1) and view.forward (1): steps through the window's selection history
 * (stores/ui.ts back/forward). The settings, usage and themes pages are not selections, so
 * not history entries: back with one of them up closes it like its Esc or × (the Themes
 * page opened from Settings goes back to Settings), revealing what was on screen before
 * it, and does not step. Stepping to another selection closes such a page anyway
 * (startViewSync). Returns whether anything changed. It steps through the window's focus
 * history (stores/focusHistory.ts): what was focused, across panes and spaces.
 */
export function historyCommand(by: 1 | -1): boolean {
  if (by === -1) {
    const v = useViewsStore.getState();
    const close = v.themesOpen ? closeThemes : v.settingsOpen ? closeSettings : v.usageOpen ? closeUsage : null;
    if (close) {
      close();
      return true;
    }
  }
  const can = canStepFocusNow(by);
  if (can) void stepFocus(by);
  return can;
}

/** Asks the selected thread's prompt for the keyboard; nothing when no thread is selected. */
function requestPromptFocus(): void {
  if (useUiStore.getState().selection.kind === "thread") useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
}

/** Opens the settings page on one of its pages (SettingPageView.id), over any other window page. */
export function openSettingsPage(page: string): void {
  setPages({ settingsOpen: true, settingsPage: page, usageOpen: false, themesOpen: false, helpOpen: false });
}

/** What a call of action.add or action.edit with ask gave (ShowView params), for the editor. */
function givenAction(params: Readonly<Record<string, string>> | undefined): GivenAction {
  const given: GivenAction = {};
  if (params?.name !== undefined) given.name = params.name;
  if (params?.command !== undefined) given.command = params.command;
  const icon = ACTION_ICONS.find((n) => n === params?.icon);
  if (icon) given.icon = icon;
  if (params?.["on-worktree-create"] !== undefined) given.onWorktreeCreate = params["on-worktree-create"] === "true";
  if (params?.mode) given.mode = params.mode;
  return given;
}

/** ShowView param of settings.open --setting: the key of the row to bring into view (internal/command ViewSettingParam). */
export const SETTING_PARAM = "setting";

/** How many frames openSettingAt waits for the settings page to draw the row. */
const SETTING_ROW_FRAMES = 30;

/**
 * Opens the settings page on `page` with the row of setting `key` in view and its editor
 * focused (focusSetting, retried while the page draws it): settings.open --setting, which a
 * notification's "Open settings" runs.
 */
export function openSettingAt(page: string, key: string): void {
  openSettingsPage(page);
  let left = SETTING_ROW_FRAMES;
  const tryFocus = () => {
    if (focusSetting(key) || --left <= 0) return;
    requestAnimationFrame(tryFocus);
  };
  requestAnimationFrame(tryFocus);
}

/** The Themes page is open with unsaved edits in its editor. */
function editingThemes(): boolean {
  return useViewsStore.getState().themesOpen && editorDirty();
}

/**
 * Sets the page flags, then runs `after`. When that closes the Themes page while its editor
 * has unsaved edits, the confirm dialog asks first; on Cancel nothing changes (and `stay` runs).
 */
function setPages(next: Partial<ViewsState>, after?: () => void, stay?: () => void): void {
  const apply = () => {
    useViewsStore.setState(next);
    after?.();
  };
  if (next.themesOpen === false && editingThemes()) afterLeavingEditor(apply, stay);
  else apply();
}

/** ShowView "themes.edit.<id>" (theme.open <theme>). */
export const THEME_EDIT_VIEW = "themes.edit.";

/** ShowView "settings.<page id>" (settings.open --page). */
export const SETTINGS_PAGE_VIEW = "settings.";

/**
 * theme.open <theme>: opens the Themes page on the theme's scheme with the editor on it (after
 * the confirm when another theme has unsaved edits). Waits for a theme just copied
 * (Customise) to arrive. False when the id is not one of the user's themes.
 */
export async function openThemeEditor(id: string): Promise<boolean> {
  if (!(await whenTheme(id))) return false;
  const t = themeById.get(id);
  if (!t?.user) {
    notify({ level: "error", title: "Cannot edit that theme", description: `${t?.name ?? id} is not one of your themes. Customize copies it first.` });
    return false;
  }
  const editing = useThemeEditorStore.getState().id;
  if (editing !== id && !(await leaveEditor())) return false;
  const views = useViewsStore.getState();
  if (!views.themesOpen) {
    resetThemePicker(t.scheme, views.settingsOpen ? "settings" : null);
    setPages({ themesOpen: true, settingsOpen: false, usageOpen: false, helpOpen: false });
  } else setPickerSlot(t.scheme);
  setPickerQuery("");
  previewTheme(id);
  // The theme already open: a clean editor takes the file as it is now (a save since), a dirty one says it changed.
  if (editing !== id) startEditing(id);
  else syncFromDisk();
  return true;
}

/** Shows a page of the open settings page (its left nav). */
export function setSettingsPage(page: string): void {
  useViewsStore.setState({ settingsPage: page });
}

export function closeSettings(): void {
  useViewsStore.setState({ settingsOpen: false });
  // Back to what was selected; a thread's prompt takes focus again.
  requestPromptFocus();
}

/**
 * Opens the Themes page editing `slot` (the slot in use when omitted), with no preview.
 * `from: "settings"` (the Choose… buttons in Settings → Appearance) makes closing it go
 * back to the settings page. On a page already open, only the slot changes.
 */
export function openThemes(slot?: ThemeSlot, from?: "settings"): void {
  const views = useViewsStore.getState();
  if (views.themesOpen) {
    // Another slot lists the other scheme's themes: the editor (on one theme) closes first.
    if (slot && slot !== useThemePickerStore.getState().slot) afterLeavingEditor(() => { setPickerSlot(slot); });
    return;
  }
  resetThemePicker(slot, from ?? (views.settingsOpen ? "settings" : null));
  useViewsStore.setState({ themesOpen: true, settingsOpen: false, usageOpen: false, helpOpen: false });
}

/**
 * Leaves the Themes page (its × and Escape), dropping its preview and its editor; back to
 * Settings when it came from there, else the sheet closes. With unsaved edits the confirm
 * dialog asks first.
 */
export function closeThemes(): void {
  if (editorDirty()) {
    afterLeavingEditor(closeThemes);
    return;
  }
  stopEditing();
  const back = useThemePickerStore.getState().returnTo === "settings";
  resetThemePicker(undefined, null);
  useViewsStore.setState({ themesOpen: false, settingsOpen: back });
  if (!back) requestPromptFocus();
}

/**
 * The "Settings" crumb in the Themes page's header: back to the settings page it came
 * from, or, when Themes was opened on its own (theme.open), to Settings →
 * Appearance, the page that leads to Themes. With unsaved edits the confirm dialog asks
 * first (setPages).
 */
export function themesToSettings(): void {
  if (useThemePickerStore.getState().returnTo === "settings") {
    closeThemes();
    return;
  }
  openSettingsPage("appearance");
}

/**
 * Escape in the settings sheet on the Themes page: back from a colour's view in the
 * editor, then out of the editor (asking first when it has changes), then the page
 * closes (closeThemes: back to Settings when it came from there).
 */
export function themesEscape(): void {
  if (editorBack()) return;
  if (useThemeEditorStore.getState().id !== null) void leaveEditor();
  else closeThemes();
}

/**
 * Closes the sheet whatever it shows (a click on its backdrop, the settings toggle):
 * Themes does not go back to Settings first. With unsaved edits in the Themes editor the
 * confirm dialog asks first.
 */
export function closeSheet(): void {
  const v = useViewsStore.getState();
  if (!v.themesOpen) {
    if (v.settingsOpen) closeSettings();
    return;
  }
  if (editorDirty()) {
    afterLeavingEditor(closeSheet);
    return;
  }
  stopEditing();
  resetThemePicker(undefined, null);
  useViewsStore.setState({ themesOpen: false, settingsOpen: false });
  requestPromptFocus();
}

export function closeUsage(): void {
  useViewsStore.setState({ usageOpen: false });
  // Like closeSettings: back to the selection, whose prompt takes focus again.
  requestPromptFocus();
}

/** help.open (cmd+/): closes the help overlay, or opens it on a tab (the guide by default). */
export function toggleHelp(tab?: HelpTab): void {
  if (useViewsStore.getState().helpOpen) setHelpOpen(false);
  else openHelp(tab);
}

/**
 * Opens the help overlay on a tab (the guide by default), or switches the open overlay
 * to it: Help > Getting Started, Help > Keyboard Shortcuts and Help.
 */
export function openHelp(tab: HelpTab = "guide"): void {
  useViewsStore.setState({ helpOpen: true, helpTab: tab });
}

export function setHelpOpen(open: boolean): void {
  useViewsStore.setState({ helpOpen: open });
}

export function setHelpTab(tab: HelpTab): void {
  useViewsStore.setState({ helpTab: tab });
}

/** Selecting something (a sidebar chord, the palette, the CLI) closes the settings or usage sheet. */
export function startViewSync(): () => void {
  let restoring = false;
  const unsubUi = useUiStore.subscribe((s, prev) => {
    if (restoring || s.selection === prev.selection || !anyViewOpen()) return;
    // Cancel in the Themes editor's confirm: the page and its edits stay, and so does what was selected under it.
    const back = () => {
      restoring = true;
      useUiStore.setState({ selection: prev.selection });
      restoring = false;
    };
    setPages({ settingsOpen: false, usageOpen: false, themesOpen: false }, undefined, back);
  });
  // However the Themes page closes, its editor goes with it.
  const unsubViews = useViewsStore.subscribe((s, prev) => {
    if (prev.themesOpen && !s.themesOpen) stopEditing();
  });
  // A terminal this window started or showed asks for the keyboard, which it cannot get under a
  // sheet over the window: the sheet closes, as selecting something does.
  const unsubPane = useShellViewStore.subscribe((s, prev) => {
    if (s.overSheetsSeq !== prev.overSheetsSeq && anyViewOpen()) setPages({ settingsOpen: false, usageOpen: false, themesOpen: false });
  });
  return () => {
    unsubUi();
    unsubViews();
    unsubPane();
  };
}
