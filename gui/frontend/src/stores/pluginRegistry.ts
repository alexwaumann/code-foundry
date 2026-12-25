/**
 * The plugin registries for Settings → Plugins → Browse: the merged index
 * (PluginService.Browse, re-read when the daemon says it changed), the install progress the
 * daemon reports per plugin (PluginEvent.install_progress), and the actions, which run the
 * plugin.* commands so their errors and confirms flow the normal way: install (then
 * plugin.enable, whose consent dialog asks before anything runs), update and uninstall (the
 * Settings dialog's purge choice, confirmed there once).
 */
import { create } from "zustand";
import type { InvokeResultView } from "@/api/command";
import { browsePlugins, installOutcome, type BrowseView, type InstallProgressView } from "@/api/plugin";
import { errorMessage } from "@/api/stream";
import { requestConfirm, registerConfirmPresenter, type ConfirmRequest } from "./confirm";
import { runCommand, runCommandForResult } from "./commands";

export type RegistryAction = "install" | "update" | "uninstall" | "enable" | "disable" | "restart" | "skill";

/** A failed action on a plugin, shown under its row (the daemon's words). */
export interface PluginFailure {
  action: RegistryAction;
  message: string;
}

export interface PluginRegistryState {
  browse: BrowseView | null;
  loading: boolean;
  /** Browse itself failed (the daemon, not a registry: those report in browse.registries). */
  error: string;
  /** The last registry epoch heard; Browse re-reads when it moves. */
  epoch: number;
  /** The latest install step per plugin name (or ref, before the name is known). */
  progress: Readonly<Record<string, InstallProgressView>>;
  /** What the GUI is doing to a plugin right now. */
  busy: Readonly<Record<string, RegistryAction>>;
  /** The last failed action per plugin, until the next try or a dismiss. An install's failure is its progress entry. */
  failures: Readonly<Record<string, PluginFailure>>;
}

export const usePluginRegistryStore = create<PluginRegistryState>()(() => ({ browse: null, loading: false, error: "", epoch: 0, progress: {}, busy: {}, failures: {} }));

let inflight: Promise<void> | null = null;
let readingNames: readonly string[] | undefined;

/** Share reads for the same installations. A changed set needs a new
 * relation for each entry even when the registry itself is cached. */
export async function loadBrowse(refresh = false, names?: readonly string[]): Promise<void> {
  if (inflight && !refresh && (!names || names === readingNames)) return inflight;
  readingNames = names;
  usePluginRegistryStore.setState({ loading: true });
  const run = browsePlugins(refresh)
    .then((browse) => {
      if (inflight !== run) return;
      usePluginRegistryStore.setState({ browse, loading: false, error: "" });
    })
    .catch((err: unknown) => {
      if (inflight !== run) return;
      usePluginRegistryStore.setState({ loading: false, error: errorMessage(err) });
    })
    .finally(() => {
      if (inflight === run) inflight = null;
    });
  inflight = run;
  return run;
}

/** The progress key of an install step: the plugin, else what was asked for. */
function progressKey(p: InstallProgressView): string {
  return p.name || p.ref;
}

/** The state after one install step. Pure. Done drops the entry; a failure stays until the next try. */
export function applyInstallProgress(s: Readonly<Record<string, InstallProgressView>>, p: InstallProgressView): Record<string, InstallProgressView> {
  const key = progressKey(p);
  const { [key]: _old, [p.ref]: _byRef, ...rest } = s;
  if (p.phase === "done") return rest;
  return { ...rest, [key]: p };
}

export function onInstallProgress(p: InstallProgressView): void {
  usePluginRegistryStore.setState((s) => ({ progress: applyInstallProgress(s.progress, p) }));
}

let reload: ReturnType<typeof setTimeout> | undefined;

/** The merged index changed: re-read Browse soon, when it has been read before. */
export function onRegistryEpoch(epoch: number): void {
  const s = usePluginRegistryStore.getState();
  if (epoch === s.epoch) return;
  usePluginRegistryStore.setState({ epoch });
  if (!s.browse) return;
  clearTimeout(reload);
  reload = setTimeout(() => void loadBrowse(), 100);
}

function setBusy(name: string, action: RegistryAction | null): void {
  usePluginRegistryStore.setState((s) => {
    const { [name]: _gone, ...busy } = s.busy;
    return { busy: action ? { ...busy, [name]: action } : busy };
  });
}

/** plugin.new --from a bundled plugin: the daemon links a disabled dev plugin. The normal event stream adds its row. */
export async function copyBundledPlugin(name: string, as: string, dir: string): Promise<string | null> {
  let failure = "";
  const result = await runCommandForResult("plugin.new", { name: as, from: name, dir }, {
    quiet: true,
    expected: () => true,
    onError: (message) => { failure = message; },
  });
  return result ? null : failure || "Could not create the copy. Check the plugin ID and folder.";
}

/** Registry installs offer to enable immediately. Restore puts a bundled plugin back disabled. */
export async function installPlugin(name: string): Promise<void> {
  setBusy(name, "install");
  usePluginRegistryStore.setState((s) => ({ progress: applyInstallProgress(s.progress, { ref: name, name, version: "", phase: "resolving", message: "", bytes: 0 }) }));
  let failure = "";
  try {
    const res = await runCommandForResult("plugin.install", { ref: name }, { quiet: true, onError: (m) => (failure = m) });
    const out = res ? installOutcome(res.resultJson) : null;
    if (!res) {
      // Failed (toasted): leave the daemon's words where the row shows them until the next
      // try or a dismiss. A declined confirm (no failure) clears the row.
      usePluginRegistryStore.setState((s) => ({ progress: failedProgress(s.progress, name, failure) }));
      return;
    }
    usePluginRegistryStore.setState((s) => ({ progress: applyInstallProgress(s.progress, { ref: name, name, version: out?.version ?? "", phase: "done", message: "", bytes: 0 }) }));
    void loadBrowse();
    // The row shows it enabled: no success toast (Settings' rows).
    if (out && !out.bundled && !out.enabled) await runCommand("plugin.enable", { plugin: out.name || name }, undefined, { inView: true });
  } catch (err) {
    usePluginRegistryStore.setState((s) => ({ progress: { ...s.progress, [name]: { ref: name, name, version: "", phase: "failed", message: errorMessage(err), bytes: 0 } } }));
  } finally {
    setBusy(name, null);
  }
}

/**
 * The progress after an install of name that did not happen: no error (the user declined a
 * confirm) drops the entry, also the step the daemon failed to ask it (a name another plugin
 * left its data behind under); the daemon's failed step stays as it said it; otherwise the
 * command's error (the daemon's text) replaces the step in flight. Pure.
 */
export function failedProgress(s: Readonly<Record<string, InstallProgressView>>, name: string, error: string): Record<string, InstallProgressView> {
  const p = s[name];
  const { [name]: _gone, ...rest } = s;
  if (!error) return rest;
  if (p?.phase === "failed") return { ...s };
  return { ...rest, [name]: { ref: p?.ref ?? name, name, version: p?.version ?? "", phase: "failed", message: error, bytes: 0 } };
}

/** Takes a failed install's words away from under its row (the next install also clears them). */
export function dismissInstallFailure(name: string): void {
  usePluginRegistryStore.setState((s) => {
    if (s.progress[name]?.phase !== "failed") return {};
    const { [name]: _gone, ...progress } = s.progress;
    return { progress };
  });
}

/**
 * Runs one command for a row: busy while it runs, its failure kept under the row (and
 * toasted). Null when it failed or the user declined a confirm. A row already busy is left
 * alone (null). No success toast: the row shows the new state (its switch, version or
 * status; an uninstalled row goes), as a saved setting does.
 */
async function act(name: string, action: RegistryAction, command: string, args: Record<string, string>): Promise<InvokeResultView | null> {
  if (usePluginRegistryStore.getState().busy[name]) return null;
  setBusy(name, action);
  let failure = "";
  try {
    const res = await runCommandForResult(command, args, { inView: true, onError: (m) => (failure = m) });
    usePluginRegistryStore.setState((s) => ({ failures: applyPluginFailure(s.failures, name, res === null && failure ? { action, message: failure } : null) }));
    return res;
  } finally {
    setBusy(name, null);
  }
}

/** The failures after an action on name: a failure replaces the last, success (or a declined confirm) clears it. Pure. */
export function applyPluginFailure(s: Readonly<Record<string, PluginFailure>>, name: string, failure: PluginFailure | null): Record<string, PluginFailure> {
  const { [name]: _gone, ...rest } = s;
  return failure ? { ...rest, [name]: failure } : rest;
}

/** Takes a failure away from under its row. */
export function dismissPluginFailure(name: string): void {
  usePluginRegistryStore.setState((s) => (name in s.failures ? { failures: applyPluginFailure(s.failures, name, null) } : {}));
}

/**
 * A row's switch and menu: plugin.enable (whose consent dialog asks first when it must, and
 * declining reads as no change), the same with enabled false, and plugin.restart.
 */
export async function runPluginAction(name: string, action: "enable" | "disable" | "restart"): Promise<boolean> {
  if (action === "restart") return (await act(name, action, "plugin.restart", { plugin: name })) !== null;
  return (await act(name, action, "plugin.enable", { plugin: name, ...(action === "disable" && { enabled: "false" }) })) !== null;
}

/**
 * Turns one of a plugin's skills on or off (skill.enable with the plugin). Not a busy row: the
 * plugin's own switch and menu stay usable. Its failure is kept under the row like the others';
 * false when it failed.
 */
export async function setPluginSkill(name: string, skill: string, on: boolean): Promise<boolean> {
  let failure = "";
  const res = await runCommandForResult("skill.enable", { skill, plugin: name, ...(!on && { enabled: "false" }) }, { inView: true, onError: (m) => (failure = m) });
  usePluginRegistryStore.setState((s) => ({ failures: applyPluginFailure(s.failures, name, res === null && failure ? { action: "skill", message: failure } : null) }));
  return res !== null;
}

/** Installs the newer version a registry lists (plugin.update <name>). */
export async function updatePlugin(name: string): Promise<boolean> {
  const done = (await act(name, "update", "plugin.update", { plugin: name })) !== null;
  if (done) void loadBrowse();
  return done;
}

/** Uninstalls a plugin the user already confirmed in the Settings dialog (purge as chosen there). */
export async function uninstallPlugin(name: string, purge: boolean): Promise<void> {
  const args = { plugin: name, purge: purge ? "true" : "false" };
  preconfirmed.add(confirmKey(args));
  try {
    if (await act(name, "uninstall", "plugin.uninstall", args)) void loadBrowse();
  } finally {
    preconfirmed.delete(confirmKey(args));
  }
}

// plugin.uninstall confirms in the daemon (Confirm, --yes on the CLI). From Settings the
// user has answered already, in the dialog with the purge choice: that call is not asked
// twice. From the palette it gets the generic confirm with the daemon's words.
const preconfirmed = new Set<string>();

function confirmKey(args: Readonly<Record<string, string>> | undefined): string {
  return `${args?.plugin ?? ""}\u0000${args?.purge === "true" ? "purge" : ""}`;
}

registerConfirmPresenter("plugin.uninstall", (req: ConfirmRequest) => (preconfirmed.has(confirmKey(req.args)) ? Promise.resolve(true) : requestConfirm(req)));
