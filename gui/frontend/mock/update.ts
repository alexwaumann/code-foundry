/**
 * Mock updater: the daemon's updater state machine (internal/store/update), ported
 * transition for transition (decide, applyLatest, autoLocked, Download, Install,
 * RequestRelaunch, SetChannel), with timers instead of gh and the installer and a mock disk
 * (the version installed and the one staged) instead of the app directory. A check
 * publishes checking first, then its answer; a newer release downloads at once; an
 * automatic download that fails goes back to Available until MAX_AUTO_ATTEMPTS, then
 * Failed; a newer release while Downloaded replaces it in the background. app.restart comes
 * back as a new daemon started from the install on disk.
 *
 * Initial state: v0.1.0, up to date, latest release v0.1.0. POST
 * /__mock/update/latest?version=v0.2.0 publishes a newer release for the next check.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { UpdateState, UpdateStatusSchema, type UpdateEventSchema } from "../src/gen/codefoundry/v1/update_pb";
import { asDaemonDeclares, verb, type CommandEntry } from "./command";
import { daemonCommand } from "./gen";
import { Code, ConnectError } from "@connectrpc/connect";
import { CommandError, wrapError } from "./errors";
import { goSeconds, MOCK_BUILD } from "./daemonCommands";
import { goJSON } from "./goJson";
import { byUser } from "./invoke";
import { tildePath } from "./requests";
import { unsavedCard, type UnsavedText } from "./unsaved";
import type { World } from "./world";

export type UpdateEventInit = MessageInitShape<typeof UpdateEventSchema>;
type UpdateStatusInit = MessageInitShape<typeof UpdateStatusSchema>;

interface MockStatus {
  state: UpdateState;
  currentVersion: string;
  enabled: boolean;
  disabledReason: string;
  releaseRepo: string;
  channel: string;
  checking: boolean;
  lastCheckedAt: Date | null;
  lastCheckError: string;
  latestVersion: string;
  targetVersion: string;
  notesUrl: string;
  progress: string;
  failureReason: string;
}

const REPO = "alexwaumann/code-foundry";
/** install.sh --stage-only's output. */
const PROGRESS = [
  "==> downloading code-foundry-darwin-arm64.tar.gz from alexwaumann/code-foundry {v}",
  "==> verifying checksum",
  "==> unpacking",
  "==> downloaded {v} to ~/.code-foundry/app.new",
];

/** The daemon's update.MaxAutoAttempts: automatic downloads of a version before it is Failed. */
const MAX_AUTO_ATTEMPTS = 3;

/**
 * What a check may start by itself (the daemon's autoMode): nothing (Download's own
 * check), a download but not of the version that just failed (the check right after a
 * failure), or anything (scheduled and requested checks).
 */
type AutoMode = "none" | "new" | "all";

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * What a restart cuts off, summed over the threads (the daemon's command.RestartCost):
 * threads that lose something, of them the ones working or waiting on the user, and the
 * background agents and shells of running threads.
 */
export interface RestartCost {
  threads: number;
  midTurn: number;
  agents: number;
  shells: number;
  /** Threads about to report background work that just ended (and running none). */
  waking: number;
}

/** The daemon's RestartCost.String: "1 thread working or waiting on you and 2 background agents". */
function costText(c: RestartCost): string {
  const parts: string[] = [];
  if (c.midTurn > 0) parts.push(`${plural(c.midTurn, "thread")} working or waiting on you`);
  if (c.agents > 0 && c.shells > 0) parts.push(`${plural(c.agents, "background agent")} and ${plural(c.shells, "shell")}`);
  else if (c.agents > 0) parts.push(plural(c.agents, "background agent"));
  else if (c.shells > 0) parts.push(plural(c.shells, "background shell"));
  if (c.waking > 0) parts.push(`${plural(c.waking, "thread")} about to report finished background work`);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`;
}

/** The daemon's backgroundWork: "2 background agents and 1 shell", "1 background shell". */
function backgroundWork(agents: number, shells: number): string {
  if (agents > 0 && shells > 0) return `${plural(agents, "background agent")} and ${plural(shells, "shell")}`;
  if (agents > 0) return plural(agents, "background agent");
  if (shells > 0) return plural(shells, "background shell");
  return "";
}

/** The daemon's RestartCost.Rows: what a restart or a stop cuts off, a row each for the question's list. */
function costRows(c: RestartCost): string[] {
  const rows: string[] = [];
  if (c.midTurn === 1) rows.push("1 thread is working or waits for you");
  else if (c.midTurn > 1) rows.push(`${String(c.midTurn)} threads are working or wait for you`);
  const work = backgroundWork(c.agents, c.shells);
  if (work) rows.push(`${work} ${c.agents + c.shells === 1 ? "is" : "are"} running`);
  if (c.waking === 1) rows.push("1 thread is about to report finished background work");
  else if (c.waking > 1) rows.push(`${String(c.waking)} threads are about to report finished background work`);
  return rows;
}

/** The daemon's lostList: "This is cut off or lost:" and a "- " row each, "" for nothing. */
function lostList(c: RestartCost, unsaved: string): string {
  const rows = costRows(c);
  if (unsaved) rows.push(unsaved);
  return rows.length === 0 ? "" : `This is cut off or lost:\n- ${rows.join("\n- ")}`;
}

/** The daemon's keepHistory: what a restart or a stop leaves of the threads. */
const KEEP_HISTORY = "Threads keep their history; a message starts each again.";
/** The daemon's staysOff: how a stopped daemon starts again. */
const STAYS_OFF = "It stays off until you press Start in the app.";
/** The daemon's stopUnless: when the unsaved text that a stop ends is not lost. */
const STOP_UNLESS = "unless a window that shows it stays open until the daemon starts again";

/** The daemon's restartConfirm: "Restart Code Foundry?", and under it "This is cut off or lost: …". */
function restartConfirm(what: string, c: RestartCost, unsaved: string): [string, string] {
  return [`${what}?`, lostList(c, unsaved) || KEEP_HISTORY];
}

/** The daemon's stopConfirm: daemon.stop's question, and under it the list of what the stop cuts off or loses. */
function stopConfirm(c: RestartCost, unsaved: string): [string, string] {
  let list = lostList(c, unsaved);
  if (!list) return ["Stop the daemon?", `Threads keep their history. ${STAYS_OFF}`];
  if (unsaved) list += "\n\nA window that shows unsaved text keeps it while it stays open.";
  return ["Stop the daemon?", `${list}\n\n${STAYS_OFF}`];
}

/** The daemon's cutOffNote: what a card says a restart or a stop cuts off. */
function cutOffNote(c: RestartCost): string {
  return c.threads === 0 ? KEEP_HISTORY : `${costText(c)} will be cut off. ${KEEP_HISTORY}`;
}

/** The daemon's sentences: those that are not empty, joined. */
const sentences = (...s: string[]) => s.filter(Boolean).join(" ");

/** The daemon's cutOff: " (cuts off 1 thread working or waiting on you)" for a restart's result, "" for none. */
function cutOff(c: RestartCost): string {
  return c.threads === 0 ? "" : ` (cuts off ${costText(c)})`;
}

/** presenceWords (internal/command presence.go): each state of the window, in words. */
const PRESENCE_WORDS = {
  none: "no app window is open",
  background: "the app's windows are hidden, minimized or covered",
  foreground: "an app window is visible, another app is in front",
} as const;

export class MockUpdater {
  status!: MockStatus;
  /** The latest release on the stable channel (what the next check finds). */
  latest = "v0.1.0";
  /** The latest release on the tip channel; "" follows the stable one. */
  latestTip = "";
  /** The next checks fail with this (Source.Latest's error) until cleared. */
  checkError = "";
  /** The next download fails with this reason (cleared after use). */
  failNext = "";
  /** Every download fails with this reason until cleared (a broken release asset). */
  failAlways = "";
  /** The next install fails with this reason (cleared after use): the installer's error. */
  failInstall = "";
  /** Download progress step interval. */
  stepMs = 250;
  relaunches = 0;
  /** The version HealthService.Ping reports: a test can have an old daemon run (runOld) until it restarts. */
  running = MOCK_BUILD.version;
  /** app.restart runs (Restart now). */
  restarts = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  /** The mock's disk: the version of the install the daemon runs from, and of the download staged beside it ("" none). */
  private onDisk = "v0.1.0";
  private staged = "";
  /** The newer version downloading in the background while Downloaded ("" none), and its timer. */
  private replacing = "";
  private replaceTimer: ReturnType<typeof setTimeout> | null = null;
  /** The version whose download failed last, and how many times in a row. */
  private failedTag = "";
  private failCount = 0;

  constructor(
    private readonly publish: (e: UpdateEventInit) => number,
    /** What a restart cuts off (the daemon's command.RestartCostOf). */
    private readonly restartCost: () => RestartCost,
    /** The daemon's Restart: the whole daemon goes down and a new one starts (World.restartDaemon, which calls comeBack), once the reply is out. */
    private readonly restartDaemon: () => void = () => {
      this.comeBack();
    },
    /** AppDeps.unsavedRow over the unsaved text the daemon holds, which ending it loses. */
    private readonly unsavedRow: () => string = () => "",
    /** The files whose unsaved text the daemon holds, by path (unsaved.Store.List). */
    private readonly unsaved: () => readonly Pick<UnsavedText, "path">[] = () => [],
  ) {
    this.reset();
  }

  reset(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.cancelReplace();
    this.failedTag = "";
    this.failCount = 0;
    this.latest = "v0.1.0";
    this.latestTip = "";
    this.checkError = "";
    this.failNext = "";
    this.failAlways = "";
    this.failInstall = "";
    this.stepMs = 250;
    this.relaunches = 0;
    this.restarts = 0;
    this.running = MOCK_BUILD.version;
    this.onDisk = "v0.1.0";
    this.staged = "";
    this.status = this.fresh("v0.1.0", "stable");
    this.emit();
  }

  /** The daemon that runs is of an older version than the window, as after an update that did not restart it. */
  runOld(version: string): void {
    this.running = version;
    this.status = this.fresh(version, this.status.channel);
    this.emit();
  }

  /** A daemon's status as Start makes it: Idle, never checked. */
  private fresh(current: string, channel: string): MockStatus {
    return {
      state: UpdateState.IDLE,
      currentVersion: current,
      enabled: true,
      disabledReason: "",
      releaseRepo: REPO,
      channel,
      checking: false,
      lastCheckedAt: null,
      lastCheckError: "",
      latestVersion: "",
      targetVersion: "",
      notesUrl: "",
      progress: "",
      failureReason: "",
    };
  }

  msg(): UpdateStatusInit {
    const s = this.status;
    return { ...s, lastCheckedAt: s.lastCheckedAt ? timestampFromDate(s.lastCheckedAt) : undefined };
  }

  event(): UpdateEventInit {
    return { event: { case: "status", value: this.msg() } };
  }

  /** publishLocked: every change is published, equal or not. */
  private emit(): void {
    this.publish(this.event());
  }

  private disabled(): CommandError {
    return new CommandError("unavailable", `updates are disabled: ${this.status.disabledReason}`);
  }

  /** moveTo: state and target, with the per-state fields kept consistent. */
  private moveTo(state: UpdateState, target: string): void {
    const s = this.status;
    if (s.state === state && s.targetVersion === target) return;
    s.state = state;
    s.targetVersion = target;
    s.notesUrl = target ? `https://github.com/${REPO}/releases/tag/${target}` : "";
    if (state !== UpdateState.DOWNLOADING) s.progress = "";
    if (state !== UpdateState.FAILED) s.failureReason = "";
  }

  private noteFailure(tag: string): void {
    if (this.failedTag === tag) this.failCount++;
    else [this.failedTag, this.failCount] = [tag, 1];
  }

  /** skipAutoLocked: a check of mode must not download tag by itself. */
  private skipAuto(mode: AutoMode, tag: string): boolean {
    return tag === this.failedTag && (mode === "new" || this.failCount >= MAX_AUTO_ATTEMPTS);
  }

  /** Store.Check: asks the source, then moves the state; a newer release starts downloading at once. */
  check(mode: AutoMode = "all"): MockStatus {
    if (!this.status.enabled) throw this.disabled();
    const s = this.status;
    s.checking = true;
    this.emit();
    s.checking = false;
    const tag = s.channel === "tip" ? this.latestTip || this.latest : this.latest;
    const err = this.checkError;
    s.lastCheckedAt = new Date();
    if (err) {
      s.lastCheckError = err;
    } else {
      s.lastCheckError = "";
      s.latestVersion = tag;
      this.applyLatest(tag);
      this.auto(mode);
    }
    this.emit();
    // updateError: a failed check is Unavailable.
    if (err) throw new ConnectError(err, Code.Unavailable);
    return s;
  }

  /** applyLatest: the state after a check that saw tag (a download kept installable while a newer one replaces it). */
  private applyLatest(tag: string): void {
    const s = this.status;
    const [next, target] = decide(s.state, s.targetVersion, s.currentVersion, this.onDisk, this.staged, tag);
    if (s.state === UpdateState.DOWNLOADED && next === UpdateState.AVAILABLE && this.staged === s.targetVersion) return;
    this.moveTo(next, target);
  }

  /** autoLocked: the download of an available version, or the replacement of a download by a newer release. */
  private auto(mode: AutoMode): void {
    const s = this.status;
    if (mode === "none") return;
    if (s.state === UpdateState.AVAILABLE) {
      if (this.replacing !== "" || this.skipAuto(mode, s.targetVersion)) return;
      this.startDownload(s.targetVersion, true);
    } else if (s.state === UpdateState.DOWNLOADED) {
      if (this.replacing !== "" || !newer(s.latestVersion, s.targetVersion) || this.skipAuto(mode, s.latestVersion)) return;
      this.startReplace(s.latestVersion);
    }
  }

  /** The download app.update starts: checks for the latest release, then stages it in the background (app.update). */
  download(): MockStatus {
    if (!this.status.enabled) throw this.disabled();
    try {
      this.check("none");
    } catch {
      // A failed check downloads the version already offered.
    }
    const s = this.status;
    if ((s.state !== UpdateState.AVAILABLE && s.state !== UpdateState.FAILED) || s.targetVersion === "") {
      if (s.state === UpdateState.DOWNLOADING) throw new CommandError("unavailable", `no update available: already downloading ${s.targetVersion}`);
      if (s.state === UpdateState.DOWNLOADED) throw new CommandError("unavailable", `no update available: ${s.targetVersion} is already downloaded; restart Code Foundry to install it`);
      throw new CommandError("unavailable", "no update available");
    }
    this.startDownload(s.targetVersion, false);
    return s;
  }

  /** startDownloadLocked + runDownload: auto marks a download no one asked for, whose failure goes back to Available. */
  private startDownload(target: string, auto: boolean): void {
    this.moveTo(UpdateState.DOWNLOADING, target);
    this.status.progress = "starting download";
    this.emit();
    PROGRESS.forEach((line, i) => {
      this.timers.push(
        setTimeout(
          () => {
            if (this.status.state !== UpdateState.DOWNLOADING) return;
            this.status.progress = line.replace("{v}", target);
            this.emit();
          },
          this.stepMs * (i + 1),
        ),
      );
    });
    this.timers.push(
      setTimeout(
        () => {
          const reason = this.failNext || this.failAlways;
          this.failNext = "";
          if (!reason) this.staged = target;
          if (reason) this.noteFailure(target);
          if (reason && auto && this.failCount < MAX_AUTO_ATTEMPTS) {
            this.moveTo(UpdateState.AVAILABLE, target);
            this.status.failureReason = reason;
          } else if (reason) {
            this.moveTo(UpdateState.FAILED, target);
            this.status.failureReason = reason;
          } else {
            if (this.failedTag === target) [this.failedTag, this.failCount] = ["", 0];
            this.moveTo(UpdateState.DOWNLOADED, target);
            this.auto("new");
          }
          this.emit();
          if (!reason) return;
          // The release may be gone since it was offered: check again at once.
          try {
            this.check("new");
          } catch {
            // In the status.
          }
        },
        this.stepMs * (PROGRESS.length + 1),
      ),
    );
  }

  /** startReplaceLocked + runReplace: a newer release downloads in the background while Downloaded stays installable. */
  private startReplace(tag: string): void {
    this.replacing = tag;
    this.replaceTimer = setTimeout(
      () => {
        this.replaceTimer = null;
        this.replacing = "";
        const reason = this.failNext || this.failAlways;
        this.failNext = "";
        if (reason) {
          this.noteFailure(tag);
          return;
        }
        this.staged = tag;
        if (this.status.state !== UpdateState.DOWNLOADED) return;
        if (this.failedTag === tag) [this.failedTag, this.failCount] = ["", 0];
        this.moveTo(UpdateState.DOWNLOADED, tag);
        this.emit();
        this.auto("new");
      },
      this.stepMs * (PROGRESS.length + 1),
    );
  }

  private cancelReplace(): void {
    if (this.replaceTimer) clearTimeout(this.replaceTimer);
    this.replaceTimer = null;
    this.replacing = "";
  }

  /** api.Update.Install: the synchronous swap app.restart runs before restarting (the staged download becomes the install). */
  install(): MockStatus {
    const s = this.status;
    if (!s.enabled) throw this.disabled();
    if (s.state !== UpdateState.DOWNLOADED) throw new CommandError("unavailable", "no update available: nothing downloaded to install");
    // Restart Now does not wait for a newer download: install the one staged.
    this.cancelReplace();
    const target = newer(this.staged, s.targetVersion) ? this.staged : s.targetVersion;
    const reason = this.onDisk === target ? "" : this.failInstall;
    this.failInstall = "";
    if (reason) {
      // Install: Failed with the installer's error, which is the answer (updateError: Unavailable).
      this.moveTo(UpdateState.FAILED, target);
      s.failureReason = reason;
      this.emit();
      throw new ConnectError(reason, Code.Unavailable);
    }
    this.onDisk = target;
    this.staged = "";
    this.moveTo(UpdateState.INSTALLED, target);
    this.emit();
    return s;
  }

  private downloadedTarget(): string {
    return this.status.state === UpdateState.DOWNLOADED ? this.status.targetVersion : "";
  }

  /** api.Update.RequestRestart: RestartRequested to every GUI listening; how many heard it. The status stays. */
  requestRestart(): number {
    return this.publish({ event: { case: "restartRequested", value: {} } });
  }

  /**
   * Store.SetChannel (update.channel): a new channel forgets the latest release, stops a
   * replacement of the old channel, and checks again in the background.
   */
  setChannel(channel: string): void {
    if (this.status.channel === channel) return;
    this.status.channel = channel;
    this.cancelReplace();
    this.status.latestVersion = "";
    this.emit();
    if (!this.status.enabled) return;
    this.timers.push(
      setTimeout(() => {
        try {
          this.check();
        } catch {
          // A failed check is in the status.
        }
      }, 0),
    );
  }

  /** RequestRelaunch: Installed becomes RestartRequired, then RelaunchRequested. */
  relaunch(): number {
    this.relaunches++;
    if (this.status.state === UpdateState.INSTALLED) {
      this.moveTo(UpdateState.RESTART_REQUIRED, this.status.targetVersion);
      this.emit();
    }
    return this.publish({ event: { case: "relaunchRequested", value: {} } });
  }

  /**
   * The daemon restarting: the mock keeps running but comes back as a new daemon started
   * from the install on disk. It installs nothing; a running download is cut off (the new
   * daemon downloads again at its first check) and one staged is noticed at start (applyDisk).
   */
  comeBack(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.cancelReplace();
    this.failedTag = "";
    this.failCount = 0;
    this.running = MOCK_BUILD.version;
    this.status = this.fresh(this.onDisk, this.status.channel);
    const [next, target] = decide(UpdateState.IDLE, "", this.status.currentVersion, this.onDisk, this.staged, "");
    this.moveTo(next, target);
    this.emit();
  }

  /** The daemon's restartWhat: what a restart does now. */
  private restartWhat(): string {
    const target = this.downloadedTarget();
    return target ? `Install ${target} and restart Code Foundry` : "Restart Code Foundry";
  }

  /** AppDeps.loses: whether ending the daemon now cuts something off or loses text. The user's own call asks only then; a thread's, a page's or a plugin's always. */
  private loses(ctx: UiContext | undefined): boolean {
    return !byUser(ctx) || this.restartCost().threads > 0 || this.unsaved().length > 0;
  }

  /** bindUnsaved: the files whose unsaved text the question names, as JSON (asked-unsaved). */
  private bindUnsaved(): string {
    return JSON.stringify(this.unsaved().map((f) => f.path));
  }

  /** unsavedSinceAsked: a file has unsaved text that the question the yes answered did not name. */
  private unsavedSinceAsked(a: Record<string, string>): boolean {
    const v = a["asked-unsaved"] ?? "";
    if (v === "") return false;
    let named: unknown;
    try {
      named = JSON.parse(v);
    } catch {
      return true;
    }
    if (!Array.isArray(named)) return true;
    return this.unsaved().some((f) => !named.includes(f.path));
  }

  /** app.restart: installs a download first (a failed install restarts nothing), announces the restart, then restarts. */
  restartApp(): { message: string; json: string } {
    const target = this.downloadedTarget();
    // A failed install restarts nothing; its error is Install's, as "install <v>: …".
    if (target) {
      try {
        this.install();
      } catch (err) {
        throw wrapError(`install ${target}`, err);
      }
    }
    const n = this.restartCost();
    const notified = this.requestRestart();
    this.restarts++;
    // The daemon's Restart follows the reply.
    setTimeout(this.restartDaemon, 0);
    let msg = `restarting Code Foundry${cutOff(n)}; the app relaunches once the daemon has stopped`;
    if (notified === 0) msg = `restarting the daemon${cutOff(n)}; no app window is connected (open it with \`code-foundry app open\`)`;
    if (target) msg = `installed ${target}; ${msg}`;
    return { message: msg, json: goJSON({ threadsInterrupted: n.threads, windows: notified, ...(target ? { installed: target } : {}) }) };
  }

  private installable(): boolean {
    const s = this.status.state;
    return (s === UpdateState.AVAILABLE || s === UpdateState.FAILED) && this.status.targetVersion !== "";
  }

  /** UpdateSummary: one line on the status ("up to date", "v0.2.0 available", …). */
  summary(): string {
    const s = this.status;
    if (!s.enabled) return `updates disabled (${s.disabledReason})`;
    const t = s.targetVersion;
    switch (s.state) {
      case UpdateState.AVAILABLE:
        return `${t} available`;
      case UpdateState.DOWNLOADING:
        return `downloading ${t}`;
      case UpdateState.DOWNLOADED:
        return `${t} downloaded; restart Code Foundry to install it`;
      case UpdateState.INSTALLED:
        return `${t} installed; restart Code Foundry to apply`;
      case UpdateState.RESTART_REQUIRED:
        return `${t} installed and the app relaunched; restart Code Foundry to apply`;
      case UpdateState.FAILED:
        return `updating to ${t} failed: ${s.failureReason}`;
    }
    if (s.lastCheckError) return `last check failed: ${s.lastCheckError}`;
    if (!s.lastCheckedAt) return "not checked yet";
    const note = this.olderStable();
    return note ? `up to date; ${note}` : "up to date";
  }

  /** olderStable: on the stable channel, a latest stable release older than this build. */
  private olderStable(): string {
    const s = this.status;
    if (s.channel !== "stable" || !newer(s.currentVersion, s.latestVersion)) return "";
    return `stable ${s.latestVersion} is older than this build; the next stable release will move you`;
  }

  /** channelSuffix: " (tip channel)" for an enabled updater. */
  private channelSuffix(): string {
    return !this.status.enabled || !this.status.channel ? "" : ` (${this.status.channel} channel)`;
  }

  commands(world: World): CommandEntry[] {
    // The updater's status as the read app.status has it, read after the command's change.
    const statusJson = async () => JSON.stringify(((await world.operationResult("app.status")) as { update: unknown }).update);
    const restartLabel = () => (this.downloadedTarget() ? "Install and restart" : "");
    return [
      verb("app.status", {
        // --fresh asks GitHub first, as the read does.
        run: async (_ctx, a) => {
          const st = (await world.operationResult("app.status", a.fresh === "true" ? { fresh: true } : {})) as { daemon: { pid: number; home: string }; window: { state: keyof typeof PRESENCE_WORDS; attended: boolean; windows: number }; network: string };
          const w = st.window;
          const what = w.attended ? "the user is looking at the app" : PRESENCE_WORDS[w.state];
          const up = Math.round((Date.now() - world.startedAt) / 1000);
          const version = `Code Foundry ${this.status.currentVersion}${MOCK_BUILD.commit ? ` (${MOCK_BUILD.commit.slice(0, 12)})` : ""}`;
          return {
            message:
              `${version} ${MOCK_BUILD.goVersion}; ${this.summary()}${this.channelSuffix()}\n` +
              `daemon: pid ${String(st.daemon.pid)}, up ${goSeconds(up)}, home ${st.daemon.home}\n` +
              `window: ${w.attended ? `${w.state}+attended` : w.state} (${what}), ${String(w.windows)} open\n` +
              `network: ${st.network}`,
            resultJson: JSON.stringify(st),
          };
        },
      }),
      verb("app.open", {
        // The daemon starts the app next to its own executable; the mock's window is the page itself.
        run: () => Promise.resolve({ message: `opened ${APP_BINARY}`, resultJson: "" }),
      }),
      {
        ...verb("app.update", {
          run: async () => {
            // An update that was found and not downloaded, or whose download failed, is downloaded at once.
            let s = this.installable() ? this.status : this.check();
            let msg = this.summary();
            if (this.installable()) {
              s = this.download();
              msg = `downloading ${s.targetVersion}`;
            } else if (s.state === UpdateState.IDLE) {
              msg = `Code Foundry ${s.currentVersion} is up to date`;
              const note = this.olderStable();
              if (note) msg += `; ${note}`;
            }
            return { message: msg + this.channelSuffix(), resultJson: await statusJson() };
          },
        }),
        // DynamicTitle: "Download vX" while one is installable.
        cmd: asDaemonDeclares({ name: "app.update", title: this.installable() ? `Download ${this.status.targetVersion}` : (daemonCommand("app.update")?.title ?? ""), category: "", description: "", keybindings: [], args: [] }),
      },
      {
        ...verb("app.restart", {
          askedAgain: (a) => this.unsavedSinceAsked(a),
          run: (_ctx, a) => {
            if (a.window === "true") {
              const n = this.relaunch();
              if (n === 0) return Promise.resolve({ message: "no app window is connected; open it with `code-foundry app open`", resultJson: goJSON({ threadsInterrupted: 0, windows: 0 }) });
              return Promise.resolve({ message: "relaunching the app", resultJson: goJSON({ threadsInterrupted: 0, windows: n }) });
            }
            const r = this.restartApp();
            return Promise.resolve({ message: r.message, resultJson: r.json });
          },
        }),
        cmd: asDaemonDeclares({
          name: "app.restart",
          title: this.downloadedTarget() ? `Install ${this.downloadedTarget()} and Restart` : (daemonCommand("app.restart")?.title ?? ""),
          category: "",
          description: "",
          keybindings: [],
          args: [],
          // The window alone cuts nothing off; the user's own call asks only when it loses something.
          confirmIf: (ctx, a) => a.window !== "true" && this.loses(ctx),
          confirm: () => restartConfirm(this.restartWhat(), this.restartCost(), this.unsavedRow()),
          confirmLabel: restartLabel,
          confirmBind: () => this.bindUnsaved(),
          // The card says the deed, and what it costs under it.
          cardQuestion: () => [`${this.restartWhat()}?`, sentences(unsavedCard(this.unsaved(), "", tildePath), cutOffNote(this.restartCost()))],
        }),
      },
      verb("daemon.stop", {
        confirmIf: (ctx) => this.loses(ctx),
        confirm: () => stopConfirm(this.restartCost(), this.unsavedRow()),
        confirmBind: () => this.bindUnsaved(),
        cardQuestion: () => ["Stop the daemon?", sentences(unsavedCard(this.unsaved(), STOP_UNLESS, tildePath), cutOffNote(this.restartCost()), STAYS_OFF)],
        askedAgain: (a) => this.unsavedSinceAsked(a),
        run: () => {
          const n = this.restartCost();
          // The mock stays up: it has no process to stop, and no window could start it again.
          return Promise.resolve({ message: `stopping the daemon${cutOff(n)}; it stays off until \`code-foundry daemon start\` starts it`, resultJson: goJSON({ threadsInterrupted: n.threads }) });
        },
      }),
    ];
  }
}

/** The app's binary the daemon opens (appwindow.Start): beside its own. */
const APP_BINARY = "/Applications/Code Foundry/code-foundry-gui";

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** update.ParseVersion: major, minor, patch and the pre-release identifiers; null when malformed. */
function parseVersion(v: string): { n: bigint[]; pre: string[] } | null {
  const m = SEMVER.exec(v);
  if (!m) return null;
  return { n: [BigInt(m[1] ?? 0), BigInt(m[2] ?? 0), BigInt(m[3] ?? 0)], pre: m[4] ? m[4].split(".") : [] };
}

const cmp = <T extends bigint | string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);

/** Version.Compare: semver precedence (a release above its pre-releases, numeric identifiers below alphanumeric). */
function compareVersions(a: { n: bigint[]; pre: string[] }, b: { n: bigint[]; pre: string[] }): number {
  for (let i = 0; i < 3; i++) {
    const c = cmp(a.n[i] ?? 0n, b.n[i] ?? 0n);
    if (c !== 0) return c;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < a.pre.length && i < b.pre.length; i++) {
    const x = a.pre[i] ?? "";
    const y = b.pre[i] ?? "";
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    const c = xn && yn ? cmp(BigInt(x), BigInt(y)) : xn ? -1 : yn ? 1 : cmp(x, y);
    if (c !== 0) return c;
  }
  return cmp(a.pre.length, b.pre.length);
}

/** update.Newer: whether candidate is a newer version than current (false when either is not semver). */
export function newer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  return a !== null && b !== null && compareVersions(a, b) > 0;
}

/**
 * update.decide: the state after a check that saw latest ("" when nothing is published),
 * given the state and target, the running version, and the versions of the install on disk
 * and of the staged download.
 */
function decide(state: UpdateState, target: string, current: string, onDisk: string, staged: string, latest: string): [UpdateState, string] {
  if (state === UpdateState.DOWNLOADING) return [state, target];
  const installed = newer(onDisk, current) ? onDisk : current;
  const keepFailed = (next: UpdateState, v: string): [UpdateState, string] => (state === UpdateState.FAILED && target === v ? [UpdateState.FAILED, target] : [next, v]);
  if (newer(latest, installed) && (staged === "" || newer(latest, staged))) return keepFailed(UpdateState.AVAILABLE, latest);
  if (newer(staged, installed)) return keepFailed(UpdateState.DOWNLOADED, staged);
  if (installed !== current) return state === UpdateState.RESTART_REQUIRED && target === installed ? [UpdateState.RESTART_REQUIRED, target] : [UpdateState.INSTALLED, installed];
  return [UpdateState.IDLE, ""];
}
