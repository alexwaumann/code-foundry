/**
 * Mock dictation: DictationService and the dictation.* commands, with no engine and no
 * microphone. Enabled is the dictation.enabled setting; the rest is scripted. A session
 * plays levels every 50 ms and the script's phrases (default two, 1 s apart), counted from
 * when its Session stream first opens; Stop with
 * flush plays the flush phrase first when the script has one. Download fills in over about
 * 1.5 s and turns dictation on.
 *
 * Controls (mock/server.ts):
 *   POST /__mock/dictation?state=off|no-model|downloading|download-failed|ready|unloaded|listening|error[&m1=true][&denied=true][&access=none|missing|granted|silent|paused][&mic=none|plain|avoiding|named|missing]
 *        (off: dictation off, no model; downloading: a static 557 MB of 874 MB; download-failed:
 *        off, no model, every source failed; listening: the CLI holds a session; unloaded: Start
 *        loads for loadMs first; access: what the host would report about the hold key, none by default;
 *        mic: what the host would report about the inputs, none by default; named and missing
 *        mean dictation.microphone is the Shure, which the test sets through settings/external)
 *   POST /__mock/dictation/script?phrases=One.|Two.[&gap=1000][&flush=Tail.][&loadMs=800][&silence=1]
 *        (silence=1: the session ends "silence" after its phrases)
 *   POST /__mock/dictation/end?reason=silence|stopped|disabled|error   (the open session ends)
 *   GET  /__mock/dictation                         ({ state, enabled, session, calls })
 */
import { randomBytes } from "node:crypto";
import { create, toJsonString, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { DictationEndReason, DictationSnapshotSchema, DictationState, type DictationSessionEventSchema } from "../src/gen/codefoundry/v1/dictation_pb";
import { verb, type CommandEntry } from "./command";
import type { EmitResult } from "./emit";
import { CommandError } from "./errors";
import { Hub } from "./hub";
import type { World } from "./world";
import { othersAsked } from "./othersAsked";

type SnapshotInit = MessageInitShape<typeof DictationSnapshotSchema>;
type SessionEventInit = MessageInitShape<typeof DictationSessionEventSchema>;

export const MODEL_NAME = "ggml-large-v3-turbo-q8_0.bin";
export /** The daemon's message when every source failed: the prefix once, a line per source. */
const DOWNLOAD_FAILED = "Download failed:\nGitHub: gh is not logged in (run gh auth login)\nhuggingface.co: the server answered 403 Forbidden";
const MODEL_SIZE = 874_188_075;
const M4 = { chip: "Apple M4 Pro", memoryBytes: 48 * 2 ** 30, m1Family: false };
const M1 = { chip: "Apple M1 Pro", memoryBytes: 16 * 2 ** 30, m1Family: true };
const DEFAULT_PHRASES = ["Then add a table test for the race.", "And run it with the detector on."];

const MAC = { uid: "mac", name: "MacBook Pro Microphone", transport: "built_in" };
const PODS = { uid: "pods", name: "AirPods Pro", transport: "bluetooth" };
const SHURE = { uid: "shure", name: "Shure MV7", transport: "usb" };
type MockMic = "plain" | "avoiding" | "named" | "missing";
type Inputs = NonNullable<SnapshotInit["inputs"]>;
type Accessibility = NonNullable<SnapshotInit["accessibility"]>;
/** What each `mic` control reports (the pick follows from it and the settings, as the daemon's). */
const MICS: Record<MockMic, Inputs> = {
  plain: { devices: [MAC, PODS, SHURE], defaultUid: "mac" },
  avoiding: { devices: [MAC, PODS, SHURE], defaultUid: "pods" },
  named: { devices: [MAC, PODS, SHURE], defaultUid: "mac", microphoneName: SHURE.name },
  missing: { devices: [MAC, PODS], defaultUid: "mac", microphoneName: SHURE.name },
};

/** dictate.PickMicrophone: the input a session opens and what the Microphone row says. */
function pickMicrophone(f: Inputs, microphone: string, avoidBluetooth: boolean): { state: string; name?: string; defaultName?: string } {
  type In = { uid?: string; name?: string; transport?: string };
  const inputs: In[] = f.devices ?? [];
  const find = (uid: string) => inputs.find((x) => x.uid === uid);
  const off = (x: In) => (f.lidClosed ?? false) && x.transport === "built_in";
  let state = "plain";
  if (microphone !== "") {
    const x = find(microphone);
    if (x && !off(x)) return { state: "named" };
    state = "missing";
  }
  const def = find(f.defaultUid ?? "");
  const defaultUsable = inputs.length > 0 && (f.defaultUid ?? "") !== "" && !(def && off(def));
  const avoided = (x: In) => avoidBluetooth && x.transport === "bluetooth";
  const defaultAvoided = def !== undefined && avoided(def);
  if (defaultUsable && !defaultAvoided) return { state };
  const usable = (x: In) => !off(x) && x.transport !== "virtual" && x.transport !== "continuity";
  const standIn = (ok: (x: In) => boolean) => inputs.find((x) => usable(x) && ok(x));
  const x = standIn((y) => y.transport === "built_in") ?? standIn((y) => !avoided(y));
  if (x) return defaultAvoided && state === "plain" ? { state: "avoiding", name: x.name ?? "", defaultName: def.name ?? "" } : { state };
  return { state };
}

/** megabytes: whole megabytes, as the daemon prints sizes. */
function megabytes(n: number | bigint): string {
  return `${String(Math.floor(Number(n) / 1_000_000))} MB`;
}

/** The daemon's DictationSummary: a snapshot in one line, plus a line per source after a download that failed from several. */
export function dictationSummary(s: SnapshotInit): string {
  const m = s.model;
  let out: string;
  switch (s.state) {
    case DictationState.DISABLED:
      out = "off";
      if (!m?.downloaded) out += "; the model is not downloaded (dictation.model.download)";
      break;
    case DictationState.NO_MODEL:
      out = "on, but the model is not downloaded (dictation.model.download)";
      break;
    case DictationState.DOWNLOADING: {
      const d = m?.download;
      out = `downloading the model: ${megabytes(d?.receivedBytes ?? 0)} of ${megabytes(d?.totalBytes ?? 0)}`;
      const bps = Number(d?.bytesPerSecond ?? 0);
      if (bps > 0) out += ` at ${megabytes(bps)}/s`;
      break;
    }
    case DictationState.LOADING:
      out = "loading the model";
      break;
    case DictationState.READY:
      out = "ready";
      break;
    case DictationState.UNLOADED:
      out = "unloaded; it loads again when you next dictate";
      break;
    case DictationState.LISTENING:
      out = `listening (session ${s.session?.id ?? ""})`;
      break;
    case DictationState.ERROR:
      return `failed: ${s.error ?? ""}`;
    default:
      out = "unknown";
  }
  const e = s.error ?? "";
  if (e.includes("\n")) out += `\n${e}`;
  else if (e !== "") out += `; ${e}`;
  if (s.micDenied) out += "; macOS denied the microphone";
  return out;
}

interface MockSession {
  id: string;
  clientId: string;
  startedAt: Date;
  hub: Hub<SessionEventInit>;
  timers: ReturnType<typeof setTimeout>[];
  ended: DictationEndReason | null;
  /** Set between Stop with flush and the session's end (DictationSession.stopping). */
  stopping: boolean;
  /** The script has begun to play (at the first Session stream). */
  playing: boolean;
}

const newSession = (clientId: string): MockSession => ({ id: `dict-${randomBytes(8).toString("hex")}`, clientId, startedAt: new Date(), hub: new Hub<SessionEventInit>(), timers: [], ended: null, stopping: false, playing: false });

export class MockDictation {
  private downloaded = false;
  private download: { received: number; total: number; bps: number; timer: ReturnType<typeof setInterval> | null } | null = null;
  private unloaded = false;
  private loading = false;
  private error = "";
  private micDenied = false;
  /** The host's last reports (DictationService.Accessibility and Inputs); null before the first, kept after the window closes. */
  private access: Accessibility | null = null;
  private inputs: Inputs | null = null;
  private composerTarget = false;
  private fieldTarget = false;
  private hardware = M4;
  private session: MockSession | null = null;
  private readonly ended = new Map<string, MockSession>();
  private script = { phrases: DEFAULT_PHRASES, gapMs: 1000, flush: "", loadMs: 800, silence: false };
  private readonly hub = new Hub<SnapshotInit>();
  /** "start <client>", "stop <session> <flush>", "download", "cancel", "remove", "denied <bool>", "composer <bool>", "allow". */
  calls: string[] = [];

  constructor(
    private readonly deps: {
      enabled: () => boolean;
      setEnabled: (on: boolean) => void;
      /** A setting's value now (the snapshot carries the dictation.* preferences and the alert volume). */
      setting: (key: string) => string;
      /** A ShowView intent to the windows; the number that got it. */
      emit: (view: string, params?: Record<string, string>) => EmitResult;
    },
  ) {}

  reset(): void {
    this.endSession(DictationEndReason.DISABLED);
    this.ended.clear();
    this.stopDownload();
    this.downloaded = false;
    this.unloaded = false;
    this.loading = false;
    this.error = "";
    this.micDenied = false;
    this.access = null;
    this.inputs = null;
    this.composerTarget = false;
    this.fieldTarget = false;
    this.hardware = M4;
    this.script = { phrases: DEFAULT_PHRASES, gapMs: 1000, flush: "", loadMs: 800, silence: false };
    this.calls = [];
    this.publish();
  }

  /** A setting changed (World's settings callback): off ends a session, like the daemon; the preferences are republished. */
  settingsChanged(): void {
    if (!this.deps.enabled() && this.session) this.endSession(DictationEndReason.DISABLED);
    if (!this.deps.enabled()) this.error = "";
    this.publish();
  }

  private state(): DictationState {
    if (this.download) return DictationState.DOWNLOADING;
    if (!this.deps.enabled()) return DictationState.DISABLED;
    if (!this.downloaded) return DictationState.NO_MODEL;
    if (this.error) return DictationState.ERROR;
    if (this.session && !this.loading) return DictationState.LISTENING;
    if (this.loading) return DictationState.LOADING;
    if (this.unloaded) return DictationState.UNLOADED;
    return DictationState.READY;
  }

  snapshot(): SnapshotInit {
    const d = this.download;
    return {
      enabled: this.deps.enabled(),
      state: this.state(),
      model: {
        name: MODEL_NAME,
        sizeBytes: BigInt(MODEL_SIZE),
        downloaded: this.downloaded,
        download: d ? { receivedBytes: BigInt(Math.floor(d.received)), totalBytes: BigInt(d.total), bytesPerSecond: BigInt(d.bps) } : undefined,
      },
      hardware: { chip: this.hardware.chip, memoryBytes: BigInt(this.hardware.memoryBytes), m1Family: this.hardware.m1Family },
      session: this.session && !this.loading ? { id: this.session.id, clientId: this.session.clientId, startedAt: timestampFromDate(this.session.startedAt), stopping: this.session.stopping } : undefined,
      error: this.error,
      micDenied: this.micDenied,
      accessibility: this.access ?? undefined,
      composerTarget: this.composerTarget,
      fieldTarget: this.fieldTarget,
      // The daemon's Prefs: the dictation.* settings the host follows, and the volume its sounds play at.
      anywhere: this.deps.setting("dictation.anywhere") === "true",
      holdKey: this.deps.setting("dictation.hold_key"),
      handsFree: this.deps.setting("dictation.hands_free") === "true",
      sounds: this.deps.setting("dictation.sounds") === "true",
      soundVolume: Number(this.deps.setting("notifications.sound_volume")) || 0,
      otherAudio: this.deps.setting("dictation.other_audio"),
      microphone: this.deps.setting("dictation.microphone"),
      avoidBluetooth: this.deps.setting("dictation.avoid_bluetooth") === "true",
      pasteLastChord: this.pasteLastChord(),
      ...(this.inputs
        ? { inputs: this.inputs, microphonePick: pickMicrophone(this.inputs, this.deps.setting("dictation.microphone"), this.deps.setting("dictation.avoid_bluetooth") === "true") }
        : {}),
    };
  }

  /** dictation.paste-last's keybinding, "" for none (pasteLastChord in internal/daemon/dictation.go). */
  private pasteLastChord(): string {
    const chord = this.deps.setting("keybindings.dictation.paste-last");
    return chord === "none" ? "" : chord;
  }

  /** The last published snapshot, as JSON: like the daemon's publishLocked, a change that leaves it equal publishes nothing. */
  private last = "";

  private publish(): void {
    const snap = this.snapshot();
    const json = toJsonString(DictationSnapshotSchema, create(DictationSnapshotSchema, snap));
    if (json === this.last) return;
    this.last = json;
    this.hub.publish(snap);
  }

  /** Watch: the snapshot and again after every change. The heartbeat is the router's (mock/heartbeat.ts). */
  watch(signal: AbortSignal): AsyncGenerator<SnapshotInit> {
    return this.hub.subscribe(signal, [this.snapshot()]);
  }

  private say(s: MockSession, text: string): void {
    s.hub.publish({ event: { case: "phrase", value: { text } } });
  }

  /** What to look at the snapshot again for. */
  changes(signal: AbortSignal): AsyncIterable<unknown>[] {
    return [this.hub.subscribe(signal)];
  }

  // ---- downloads ----

  startDownload(): SnapshotInit {
    if (this.downloaded) throw new CommandError("unavailable", "the dictation model is already downloaded");
    this.calls.push("download");
    if (this.download) return this.snapshot();
    const d: { received: number; total: number; bps: number; timer: ReturnType<typeof setInterval> | null } = { received: 0, total: MODEL_SIZE, bps: 0, timer: null };
    this.download = d;
    this.error = "";
    d.timer = setInterval(() => {
      d.received = Math.min(d.total, d.received + d.total / 15);
      d.bps = 11_200_000;
      if (d.received >= d.total) {
        this.stopDownload();
        this.downloaded = true;
        // Like the daemon: a finished download turns dictation on.
        if (!this.deps.enabled()) this.deps.setEnabled(true);
      }
      this.publish();
    }, 100);
    this.publish();
    return this.snapshot();
  }

  cancelDownload(): SnapshotInit {
    this.calls.push("cancel");
    this.stopDownload();
    this.publish();
    return this.snapshot();
  }

  removeModel(): SnapshotInit {
    this.calls.push("remove");
    this.stopDownload();
    this.endSession(DictationEndReason.DISABLED);
    this.downloaded = false;
    this.error = "";
    this.publish();
    return this.snapshot();
  }

  private stopDownload(): void {
    if (this.download?.timer) clearInterval(this.download.timer);
    this.download = null;
  }

  // ---- sessions ----

  async start(clientId: string, signal?: AbortSignal): Promise<string> {
    // The API's check, before the store's.
    if (!clientId) throw new ConnectError("client_id is required", Code.InvalidArgument);
    this.calls.push(`start ${clientId}`);
    if (!this.deps.enabled()) throw new CommandError("unavailable", "dictation is off (settings: dictation.enabled)");
    if (!this.downloaded || this.download) throw new CommandError("unavailable", "the dictation model is not downloaded");
    if (this.error) throw new CommandError("unavailable", `the dictation engine failed: ${this.error}`);
    if (this.session && !this.session.ended) {
      if (this.session.clientId === clientId && !this.session.stopping) return this.session.id;
      throw new ConnectError("another composer is dictating; stop it first", Code.Aborted);
    }
    const s = newSession(clientId);
    this.session = s;
    if (this.unloaded) {
      this.loading = true;
      this.publish();
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, this.script.loadMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        });
      });
      this.loading = false;
      this.unloaded = false;
      if (signal?.aborted || this.session !== s) {
        if (this.session === s) this.session = null;
        this.publish();
        throw new ConnectError("cancelled", Code.Canceled);
      }
      s.startedAt = new Date();
    }
    this.publish();
    return s.id;
  }

  /**
   * Levels every 50 ms, the script's phrases `gapMs` apart, and silence's end when scripted.
   * The script is what the user says, which they say once the mic listens: played from Start,
   * a short gap's phrase went out before a page that heard Start late was listening, and the
   * session's Hub, like the daemon's bus, keeps nothing for a later subscriber.
   */
  private play(s: MockSession): void {
    if (s.playing) return;
    s.playing = true;
    let t = 0;
    const level = setInterval(() => {
      t += 1;
      // Speech-like: syllables (a fast wobble) inside words (a slower one).
      const rms = 0.004 + 0.16 * Math.abs(Math.sin(t * 1.7)) * Math.abs(Math.sin(t * 0.45));
      s.hub.publish({ event: { case: "level", value: { rms } } });
    }, 50);
    s.timers.push(level);
    this.script.phrases.forEach((text, i) => {
      s.timers.push(
        setTimeout(() => {
          this.say(s, text);
        }, this.script.gapMs * (i + 1)),
      );
    });
    if (this.script.silence) {
      s.timers.push(
        setTimeout(() => {
          if (this.session === s) this.endSession(DictationEndReason.SILENCE);
        }, this.script.gapMs * (this.script.phrases.length + 1)),
      );
    }
  }

  stop(sessionId: string, flush: boolean): void {
    this.calls.push(`stop ${sessionId} ${String(flush)}`);
    const s = this.session;
    if (s?.id !== sessionId || s.stopping) return;
    // Like the store: a stop with flush shows the session as stopping until its end.
    if (flush) {
      s.stopping = true;
      this.publish();
    }
    if (flush && this.script.flush) this.say(s, this.script.flush);
    this.endSession(flush ? DictationEndReason.STOPPED : DictationEndReason.DISCARDED);
  }

  /** The open session ends with `reason` (controls, disabling, removing). */
  endSession(reason: DictationEndReason): void {
    const s = this.session;
    if (!s) return;
    for (const t of s.timers) clearTimeout(t);
    s.ended = reason;
    s.hub.publish({ event: { case: "ended", value: { reason } } });
    this.ended.set(s.id, s);
    this.session = null;
    this.loading = false;
    this.publish();
  }

  /** Session: an ended session's end alone; a live one's heartbeat first (opening the stream), then its events until ended. */
  async *sessionEvents(sessionId: string, signal: AbortSignal): AsyncGenerator<SessionEventInit> {
    const s = this.session?.id === sessionId ? this.session : this.ended.get(sessionId);
    if (!s) throw new ConnectError("no such dictation session", Code.NotFound);
    if (s.ended !== null) {
      yield { event: { case: "ended", value: { reason: s.ended } } };
      return;
    }
    yield { event: { case: "heartbeat", value: {} } };
    // Its timers publish later, by which time the loop below has subscribed.
    this.play(s);
    for await (const ev of s.hub.subscribe(signal)) {
      yield ev;
      if (ev.event?.case === "ended") return;
    }
  }

  setMicDenied(denied: boolean): void {
    this.calls.push(`denied ${String(denied)}`);
    this.micDenied = denied;
    this.publish();
  }

  /** DictationService.Accessibility: the host's report, kept until the next (a window closing leaves it). */
  reportAccessibility(a: Accessibility): void {
    this.access = { granted: a.granted ?? false, tapSilent: a.tapSilent ?? false, paused: a.paused ?? false, listName: a.listName ?? "", executable: a.executable ?? "" };
    this.publish();
  }

  /** DictationService.Inputs: the host's report about the input devices, kept until the next. */
  reportInputs(i: Inputs): void {
    this.inputs = {
      devices: (i.devices ?? []).map((d) => ({ uid: d.uid ?? "", name: d.name ?? "", transport: d.transport ?? "" })),
      defaultUid: i.defaultUid ?? "",
      lidClosed: i.lidClosed ?? false,
      microphoneName: i.microphoneName ?? "",
    };
    this.publish();
  }

  setComposerTarget(available: boolean, field = false): void {
    this.calls.push(`composer ${String(available)}`);
    this.composerTarget = available;
    this.fieldTarget = field && !available;
    this.publish();
  }

  // ---- controls ----

  control(q: URLSearchParams): Record<string, unknown> {
    const state = q.get("state");
    if (q.has("m1")) this.hardware = q.get("m1") === "true" ? M1 : M4;
    if (q.has("denied")) this.micDenied = q.get("denied") === "true";
    const mic = q.get("mic");
    if (mic === "none") this.inputs = null;
    else if (mic === "plain" || mic === "avoiding" || mic === "named" || mic === "missing") this.inputs = MICS[mic];
    const access = q.get("access");
    if (access !== null) {
      this.access = access === "none" ? null : { granted: access !== "missing", tapSilent: access === "silent", paused: access === "paused", listName: "Device Control and Data Access", executable: "/Users/you/.code-foundry/app/Code Foundry" };
    }
    if (state !== null) {
      this.endSession(DictationEndReason.DISABLED);
      this.stopDownload();
      this.error = "";
      this.unloaded = false;
      this.loading = false;
      const on = !["off", "downloading", "download-failed"].includes(state);
      this.downloaded = !["off", "no-model", "downloading", "download-failed"].includes(state);
      if (state === "downloading") this.download = { received: 557_000_000, total: MODEL_SIZE, bps: 11_200_000, timer: null };
      if (state === "unloaded") this.unloaded = true;
      if (state === "error") this.error = "the engine exited 3 times in a row: signal: killed";
      if (this.deps.enabled() !== on) this.deps.setEnabled(on);
      // After the setting: turning it off clears the error.
      if (state === "download-failed") this.error = DOWNLOAD_FAILED;
      if (state === "listening") {
        this.session = newSession("cli");
      }
    }
    this.publish();
    return this.json();
  }

  scriptControl(q: URLSearchParams): Record<string, unknown> {
    if (q.has("phrases")) this.script.phrases = (q.get("phrases") ?? "").split("|").filter(Boolean);
    if (q.has("gap")) this.script.gapMs = Number(q.get("gap"));
    if (q.has("flush")) this.script.flush = q.get("flush") ?? "";
    if (q.has("loadMs")) this.script.loadMs = Number(q.get("loadMs"));
    if (q.has("silence")) this.script.silence = q.get("silence") === "1";
    return this.json();
  }

  endControl(q: URLSearchParams): Record<string, unknown> {
    const reasons: Record<string, DictationEndReason> = {
      silence: DictationEndReason.SILENCE,
      stopped: DictationEndReason.STOPPED,
      disabled: DictationEndReason.DISABLED,
      error: DictationEndReason.ERROR,
    };
    this.endSession(reasons[q.get("reason") ?? "silence"] ?? DictationEndReason.SILENCE);
    return this.json();
  }

  json(): Record<string, unknown> {
    return {
      state: DictationState[this.state()],
      enabled: this.deps.enabled(),
      downloaded: this.downloaded,
      session: this.session ? { id: this.session.id, clientId: this.session.clientId } : null,
      micDenied: this.micDenied,
      calls: this.calls,
    };
  }

  // ---- commands (internal/command/commands_dictation.go) ----

  commands(world: World): CommandEntry[] {
    const off = "dictation is off (Settings → Dictation)";
    const usable = () => this.deps.enabled() && this.downloaded;
    // msg, and dictation as dictation.status has it now.
    const result = async (message: string) => ({ message, resultJson: JSON.stringify(await world.operationResult("dictation.status")) });
    // EmitTo(...).CLIResult: the message only for the CLI (no view); the GUI shows the change.
    const emitted = (ctx: UiContext | undefined, view: string, params?: Record<string, string>) => this.deps.emit(view, params).cliResult(ctx);
    return [
      verb("dictation.toggle", {
        when: usable,
        whyUnavailable: () => (this.deps.enabled() ? "the dictation model is not downloaded (dictation.model.download)" : off),
        run: (c) => emitted(c, "dictation.toggle"),
      }),
      verb("dictation.allow", {
        when: () => this.deps.enabled() && this.access !== null && !this.access.granted,
        whyUnavailable: () => (!this.deps.enabled() ? off : this.access === null ? "the app is not open" : "macOS already allows it"),
        whenUnknown: () => this.deps.enabled() && this.access === null,
        run: (c) => {
          this.calls.push("allow");
          return emitted(c, "dictation.allow");
        },
      }),
      // The host has the key: it says so in its next report.
      verb("dictation.hold-key", {
        run: (c, a) => {
          if ((a.phase === undefined) === (a.paused === undefined)) throw new CommandError("invalid", "phase: give phase or paused");
          if (a.phase !== undefined) return emitted(c, "dictation.hold-key", { phase: a.phase });
          const paused = a.paused !== "false";
          if (!(this.deps.enabled() && this.access?.granted === true && (this.access.paused ?? false) === !paused)) {
            // The app not open yet passes; the rest stay until the user changes them.
            if (this.deps.enabled() && this.access === null) throw new CommandError("unavailable", "the app is not open", true, { why: "unavailable" });
            throw new CommandError(
              "unavailable",
              !this.deps.enabled()
                ? off
                : !this.access?.granted
                  ? "macOS does not let the app hear the hold key (Settings → Dictation → Allow)"
                  : paused
                    ? "the hold key is paused already"
                    : "the hold key is not paused",
              true,
              { why: "not-applicable" },
            );
          }
          return emitted(c, paused ? "dictation.hold-key.pause" : "dictation.hold-key.resume");
        },
      }),
      // The host carries these two out, so here they only say so.
      ...["dictation.paste-last", "dictation.recent.open"].map((name) =>
        verb(name, { when: () => this.deps.enabled(), whyUnavailable: () => off, run: (c) => emitted(c, name) }),
      ),
      verb("dictation.model.download", {
        when: () => !this.downloaded && !this.download,
        whyUnavailable: () => (this.downloaded ? "the model is already downloaded" : "the model is downloading"),
        run: () => {
          const s = this.startDownload();
          return result(`downloading ${s.model?.name ?? MODEL_NAME} (${megabytes(s.model?.sizeBytes ?? 0)}); dictation turns on when it finishes (dictation.status shows progress)`);
        },
      }),
      // While the model downloads, it is the download that stops, and that asks nothing.
      withTitle(
        verb("dictation.model.remove", {
          when: () => this.downloaded || this.download !== null,
          whyUnavailable: () => "the model is not downloaded",
          confirmIf: othersAsked(() => this.download === null),
          run: () => {
            if (this.download !== null) {
              this.cancelDownload();
              return result("download canceled");
            }
            this.removeModel();
            return result("dictation model removed");
          },
        }),
        // DynamicTitle
        () => (this.download !== null ? "Cancel Dictation Model Download" : undefined),
      ),
      verb("dictation.status", {
        run: () => result(`dictation: ${dictationSummary(this.snapshot())}`),
      }),
    ];
  }
}

/** e with the title its daemon command computes when asked (Command.DynamicTitle), where it gives one. */
function withTitle(e: CommandEntry, title: () => string | undefined): CommandEntry {
  return {
    ...e,
    get cmd() {
      const t = title();
      return t ? { ...e.cmd, title: t } : e.cmd;
    },
  };
}
