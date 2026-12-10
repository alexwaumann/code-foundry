/**
 * Mock updater: the daemon's UpdateService state machine (internal/store/update) with
 * timers instead of gh and the installer. Driven by the app.* commands and by test
 * controls (see server.ts /__mock/update/*). A check that finds a newer release downloads
 * it at once (Available → Downloading → Downloaded). An automatic download that fails goes
 * back to Available with the reason and the next check tries again (not the one the
 * failure itself runs); after MAX_AUTO_ATTEMPTS failures of the same version it is Failed
 * and checks stop downloading it. Download (app.update) checks first, then downloads by
 * hand (failing → Failed). A newer release while Downloaded downloads in the background
 * and replaces the target when done, staying Downloaded throughout. Install, which
 * app.restart runs first, swaps it in: Downloaded → Installed.
 *
 * Initial state: v0.1.0, up to date, latest release v0.1.0. POST
 * /__mock/update/latest?version=v0.2.0 publishes a newer release for the next check.
 */
import { create, toJsonString, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { UpdateState, UpdateStatusSchema, type UpdateEventSchema } from "../src/gen/codefoundry/v1/update_pb";
import { asDaemonDeclares, verb, type CommandEntry } from "./command";
import { daemonCommand } from "./gen";
import { CommandError } from "./errors";
import { goJSON } from "./goJson";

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

/** The daemon's restartConfirm: "Restart the daemon? Threads keep their history; …". */
function restartConfirm(what: string, c: RestartCost): string {
  if (c.threads === 0) return `${what}? Threads keep their history; a message starts each again.`;
  return `${costText(c)} will be cut off. ${what} anyway?`;
}

/** The daemon's cutOff: " (cuts off 1 thread working or waiting on you)" for a restart's result, "" for none. */
function cutOff(c: RestartCost): string {
  return c.threads === 0 ? "" : ` (cuts off ${costText(c)})`;
}

export class MockUpdater {
  status!: MockStatus;
  latest = "v0.1.0";
  /** The next download fails with this reason (cleared after use). */
  failNext = "";
  /** Download progress step interval. */
  stepMs = 250;
  relaunches = 0;
  /** app.restart runs (Restart now). */
  restarts = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  /** A newer release is replacing the download (one at a time). */
  private replacing = false;
  /** The version whose download failed last, and how many times in a row. */
  private failedTag = "";
  private failCount = 0;

  constructor(
    private readonly publish: (e: UpdateEventInit) => number,
    /** What a restart cuts off (the daemon's command.RestartCostOf). */
    private readonly restartCost: () => RestartCost,
  ) {
    this.reset();
  }

  reset(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.replacing = false;
    this.failedTag = "";
    this.failCount = 0;
    this.latest = "v0.1.0";
    this.failNext = "";
    this.stepMs = 250;
    this.relaunches = 0;
    this.restarts = 0;
    this.status = {
      state: UpdateState.IDLE,
      currentVersion: "v0.1.0",
      enabled: true,
      disabledReason: "",
      releaseRepo: REPO,
      channel: "stable",
      checking: false,
      lastCheckedAt: null,
      lastCheckError: "",
      latestVersion: "",
      targetVersion: "",
      notesUrl: "",
      progress: "",
      failureReason: "",
    };
    this.emit();
  }

  msg(): UpdateStatusInit {
    const s = this.status;
    return { ...s, lastCheckedAt: s.lastCheckedAt ? timestampFromDate(s.lastCheckedAt) : undefined };
  }

  event(): UpdateEventInit {
    return { event: { case: "status", value: this.msg() } };
  }

  private emit(): void {
    this.publish(this.event());
  }

  /** Moves to state (test control and internal transitions). */
  set(state: UpdateState, target = this.status.targetVersion, extra: Partial<MockStatus> = {}): void {
    const notesUrl = target ? `https://github.com/${REPO}/releases/tag/${target}` : "";
    this.status = { ...this.status, state, targetVersion: target, notesUrl, progress: "", failureReason: "", ...extra };
    this.emit();
  }

  /** Whether a check of mode must not download tag by itself (the daemon's skipAutoLocked). */
  private skipAuto(mode: AutoMode, tag: string): boolean {
    return mode === "none" || (tag === this.failedTag && (mode === "new" || this.failCount >= MAX_AUTO_ATTEMPTS));
  }

  check(mode: AutoMode = "all"): MockStatus {
    if (!this.status.enabled) throw new CommandError("unavailable", `updates are disabled: ${this.status.disabledReason}`);
    const s = this.status;
    s.lastCheckedAt = new Date();
    s.latestVersion = this.latest;
    s.lastCheckError = "";
    // A download running decides; a failure of the latest stays (Try again).
    if (s.state === UpdateState.DOWNLOADING || (s.state === UpdateState.FAILED && s.targetVersion === this.latest)) {
      this.emit();
      return s;
    }
    const newer = this.latest !== s.currentVersion && this.latest > s.currentVersion;
    // A download or an install of the latest stays; a newer release is downloaded over it.
    const installedTarget = s.state === UpdateState.DOWNLOADED || s.state === UpdateState.INSTALLED || s.state === UpdateState.RESTART_REQUIRED ? s.targetVersion : "";
    if (newer && s.state === UpdateState.DOWNLOADED && this.latest > s.targetVersion) {
      this.emit();
      if (mode !== "none") this.replace(this.latest);
    } else if (newer && this.latest !== installedTarget) {
      // Already offered: the state and its failure reason stay.
      if (s.state !== UpdateState.AVAILABLE || s.targetVersion !== this.latest) this.set(UpdateState.AVAILABLE, this.latest);
      else this.emit();
      if (!this.skipAuto(mode, this.latest)) this.startDownload(true);
    } else if (!installedTarget) this.set(UpdateState.IDLE, "");
    else this.emit();
    return this.status;
  }

  /** The background replacement of a download by a newer release: Downloaded stays until it is done. */
  private replace(target: string): void {
    if (this.replacing) return;
    this.replacing = true;
    this.timers.push(
      setTimeout(
        () => {
          this.replacing = false;
          if (this.status.state === UpdateState.DOWNLOADED) this.set(UpdateState.DOWNLOADED, target);
        },
        this.stepMs * (PROGRESS.length + 1),
      ),
    );
  }

  /** UpdateService.Download: checks for the latest release, then stages it in the background (app.update). */
  download(): string {
    if (!this.status.enabled) throw new CommandError("unavailable", `updates are disabled: ${this.status.disabledReason}`);
    this.check("none");
    const s = this.status;
    if ((s.state !== UpdateState.AVAILABLE && s.state !== UpdateState.FAILED) || s.targetVersion === "") {
      if (s.state === UpdateState.DOWNLOADING) throw new CommandError("unavailable", `no update available: already downloading ${s.targetVersion}`);
      if (s.state === UpdateState.DOWNLOADED) throw new CommandError("unavailable", `no update available: ${s.targetVersion} is already downloaded; restart Code Foundry to install it`);
      throw new CommandError("unavailable", "no update available");
    }
    return this.startDownload(false);
  }

  /** Downloads the target; auto: a check started it, so a failure goes back to Available until MAX_AUTO_ATTEMPTS. */
  private startDownload(auto: boolean): string {
    const target = this.status.targetVersion;
    this.set(UpdateState.DOWNLOADING, target, { progress: "starting installer" });
    PROGRESS.forEach((line, i) => {
      this.timers.push(
        setTimeout(
          () => {
            if (this.status.state !== UpdateState.DOWNLOADING) return;
            this.status = { ...this.status, progress: line.replace("{v}", target) };
            this.emit();
          },
          this.stepMs * (i + 1),
        ),
      );
    });
    this.timers.push(
      setTimeout(
        () => {
          if (this.failNext) {
            const reason = this.failNext;
            this.failNext = "";
            if (this.failedTag === target) this.failCount++;
            else [this.failedTag, this.failCount] = [target, 1];
            if (auto && this.failCount < MAX_AUTO_ATTEMPTS) this.set(UpdateState.AVAILABLE, target, { failureReason: reason });
            else this.set(UpdateState.FAILED, target, { failureReason: reason });
            // The release may be gone since it was offered: check again at once.
            if (this.status.enabled) this.check("new");
          } else {
            if (this.failedTag === target) [this.failedTag, this.failCount] = ["", 0];
            this.set(UpdateState.DOWNLOADED, target);
          }
        },
        this.stepMs * (PROGRESS.length + 1),
      ),
    );
    return `downloading ${target}`;
  }

  /** UpdateService.Install: the synchronous swap app.restart runs before restarting. */
  install(): string {
    if (!this.status.enabled) throw new CommandError("unavailable", `updates are disabled: ${this.status.disabledReason}`);
    if (this.status.state !== UpdateState.DOWNLOADED) throw new CommandError("unavailable", "no update available: nothing downloaded to install");
    this.set(UpdateState.INSTALLED);
    return this.status.targetVersion;
  }

  private downloadedTarget(): string {
    return this.status.state === UpdateState.DOWNLOADED ? this.status.targetVersion : "";
  }

  /** UpdateService.RequestRestart: RestartRequested to every GUI listening; how many heard it. */
  requestRestart(): number {
    return this.publish({ event: { case: "restartRequested", value: {} } });
  }

  /**
   * Store.SetChannel (update.channel): a new channel forgets the latest release and checks
   * again in the background.
   */
  setChannel(channel: string): void {
    if (this.status.channel === channel) return;
    this.status = { ...this.status, channel, latestVersion: "" };
    this.replacing = false;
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

  relaunch(): number {
    this.relaunches++;
    if (this.status.state === UpdateState.INSTALLED) this.set(UpdateState.RESTART_REQUIRED);
    return this.publish({ event: { case: "relaunchRequested", value: {} } });
  }

  /**
   * daemon.restart: the mock keeps running but comes back as the installed version. It
   * installs nothing: a download survives (the new daemon starts in Downloaded), and one
   * still running is cut off (the real daemon downloads again at its first check).
   */
  restart(): string {
    if (this.status.state === UpdateState.DOWNLOADING) {
      for (const t of this.timers) clearTimeout(t);
      this.timers = [];
    }
    this.replacing = false;
    this.failedTag = "";
    this.failCount = 0;
    const n = this.restartCost();
    const installed = this.status.state === UpdateState.INSTALLED || this.status.state === UpdateState.RESTART_REQUIRED;
    if (installed) this.status.currentVersion = this.status.targetVersion;
    if (this.status.state !== UpdateState.DOWNLOADED) this.set(UpdateState.IDLE, "");
    else this.emit();
    return `restarting the daemon${cutOff(n)}; the next client starts the installed version`;
  }

  /** app.restart: installs a download first (a failed install restarts nothing), announces the restart, then restarts. */
  restartApp(): { message: string; json: string } {
    const target = this.downloadedTarget();
    if (target) {
      try {
        this.install();
      } catch (err) {
        throw new CommandError(err instanceof CommandError ? err.kind : "unavailable", `install ${target}: ${(err as Error).message}`);
      }
    }
    const n = this.restartCost();
    const notified = this.requestRestart();
    this.restarts++;
    this.restart();
    let msg = `restarting Code Foundry${cutOff(n)}; the app relaunches once the daemon has stopped`;
    if (notified === 0) msg = `restarting the daemon${cutOff(n)}; no app window is connected (open it with \`code-foundry gui\`)`;
    if (target) msg = `installed ${target}; ${msg}`;
    return { message: msg, json: goJSON({ threads_interrupted: n.threads, gui_notified: notified, ...(target ? { installed: target } : {}) }) };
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

  private statusJson(): string {
    return toJsonString(UpdateStatusSchema, create(UpdateStatusSchema, this.msg()));
  }

  commands(): CommandEntry[] {
    const restartLabel = () => (this.downloadedTarget() ? "Install and restart" : "");
    return [
      verb("app.version", {
        run: () => {
          const s = this.status;
          const summary = this.summary();
          return Promise.resolve({
            message: `Code Foundry ${s.currentVersion}; ${summary}${this.channelSuffix()}`,
            resultJson: goJSON({ version: s.currentVersion, ...(s.releaseRepo ? { release_repo: s.releaseRepo } : {}), ...(s.channel ? { channel: s.channel } : {}), update: summary, ...(s.latestVersion ? { latest: s.latestVersion } : {}), ...(s.targetVersion ? { target: s.targetVersion } : {}) }),
          });
        },
      }),
      verb("app.update.check", {
        run: () => {
          const s = this.check();
          let msg = this.summary();
          if (s.state === UpdateState.IDLE) {
            msg = `Code Foundry ${s.currentVersion} is up to date`;
            const note = this.olderStable();
            if (note) msg += `; ${note}`;
          }
          return Promise.resolve({ message: msg + this.channelSuffix(), resultJson: this.statusJson() });
        },
      }),
      {
        ...verb("app.update", { when: () => this.installable(), run: () => Promise.resolve({ message: this.download(), resultJson: this.statusJson() }) }),
        // DynamicTitle: "Download vX" while one is installable.
        cmd: asDaemonDeclares({ name: "app.update", title: this.installable() ? `Download ${this.status.targetVersion}` : (daemonCommand("app.update")?.title ?? ""), category: "", description: "", keybindings: [], args: [] }),
      },
      verb("app.relaunch", {
        run: () => (this.relaunch() === 0 ? "no app window is connected; open it with `code-foundry gui`" : "relaunching the app"),
      }),
      {
        ...verb("app.restart", { run: () => Promise.resolve(this.restartApp()).then((r) => ({ message: r.message, resultJson: r.json })) }),
        cmd: asDaemonDeclares({
          name: "app.restart",
          title: this.downloadedTarget() ? `Install ${this.downloadedTarget()} and Restart` : (daemonCommand("app.restart")?.title ?? ""),
          category: "",
          description: "",
          keybindings: [],
          args: [],
          confirm: () => restartConfirm(this.downloadedTarget() ? `Install ${this.downloadedTarget()} and restart Code Foundry` : "Restart Code Foundry", this.restartCost()),
          confirmLabel: restartLabel,
        }),
      },
      verb("daemon.restart", {
        confirm: () => restartConfirm("Restart the daemon", this.restartCost()),
        run: () => {
          const n = this.restartCost();
          return Promise.resolve({ message: this.restart(), resultJson: goJSON({ threads_interrupted: n.threads }) });
        },
      }),
    ];
  }
}

/** update.Newer: whether a is a newer version than b. */
function newer(a: string, b: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
