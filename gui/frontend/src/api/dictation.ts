/**
 * DictationService as the GUI sees it: the snapshot (Watch), one session's events
 * (Session), Start and Stop, and where a hold in this window goes (Report); and the word list
 * and what corrections teach it, by name. Download, cancel and remove are user actions, so they
 * run as the dictation.* commands, not here.
 */
import {
  DictationEndReason,
  DictationService,
  DictationState,
  type DictationSessionEvent,
  type DictationSnapshot,
} from "@/gen/codefoundry/v1/dictation_pb";
import type { DictationCorrection } from "@/lib/dictatedText";
import type { DictationTerm } from "@/pagelib/operations";
import { invokeCommand } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { follow, WINDOW } from "./reads";
import { HEARTBEAT, type Heartbeat } from "./stream";
import { ms } from "./timestamp";

export type DictationStateView = "disabled" | "noModel" | "downloading" | "loading" | "ready" | "unloaded" | "listening" | "error";

export interface DictationDownloadView {
  receivedBytes: number;
  totalBytes: number;
  /** 0 until known. */
  bytesPerSecond: number;
}

export interface DictationView {
  /** dictation.enabled. */
  enabled: boolean;
  state: DictationStateView;
  model: {
    name: string;
    sizeBytes: number;
    downloaded: boolean;
    /** The running download; null when none runs. */
    download: DictationDownloadView | null;
  };
  hardware: { chip: string; memoryBytes: number; m1Family: boolean };
  /** The open session; null unless listening. */
  session: { id: string; clientId: string; startedAtMs: number; stopping: boolean } | null;
  /** The engine's failure in ERROR, else the last download's failure ("" when none). */
  error: string;
  /** macOS denied the microphone (the host says so). */
  micDenied: boolean;
  /** What macOS allows the hold key, as the host last said; null before it has. */
  accessibility: DictationAccessibilityView | null;
  /** The daemon's word on whether a composer can take dictation (what this window told it). */
  composerTarget: boolean;
  /** The daemon's word on whether another text field of the window has the keyboard (what this window told it). */
  fieldTarget: boolean;
  /** The Mac's inputs and what the settings choose among them, as the host last said; null before it has. */
  microphone: DictationMicrophoneView | null;
}

/** An input device. `transport` says what the menu notes: "bluetooth", "usb", or something it leaves out. */
export interface DictationInputView {
  uid: string;
  name: string;
  transport: string;
}

/** The Microphone row's facts: which of its descriptions, and the names in it. */
export interface DictationMicrophoneView {
  devices: DictationInputView[];
  state: "plain" | "avoiding" | "named" | "missing";
  /** While avoiding: what is listened to, and the Bluetooth default passed over. */
  listeningName: string;
  defaultName: string;
  /** The last name seen for the chosen microphone, connected or not. */
  chosenName: string;
}

/** What macOS allows the hold key. */
export interface DictationAccessibilityView {
  granted: boolean;
  /** Granted, but the host's event tap hears nothing: it needs a restart. */
  tapSilent: boolean;
  /** The user paused the hold key in the menu bar item, until they resume it or the app quits. */
  paused: boolean;
  /** What System Settings calls the list on this macOS. */
  listName: string;
  /** The host's executable, for adding it to the list by hand. */
  executable: string;
}

export type DictationEndView = "stopped" | "silence" | "disabled" | "error" | "discarded";

export type DictationSessionEventView = { kind: "level"; rms: number } | { kind: "phrase"; text: string } | { kind: "ended"; reason: DictationEndView };

const stateMap: Record<DictationState, DictationStateView> = {
  [DictationState.UNSPECIFIED]: "disabled",
  [DictationState.DISABLED]: "disabled",
  [DictationState.NO_MODEL]: "noModel",
  [DictationState.DOWNLOADING]: "downloading",
  [DictationState.LOADING]: "loading",
  [DictationState.READY]: "ready",
  [DictationState.UNLOADED]: "unloaded",
  [DictationState.LISTENING]: "listening",
  [DictationState.ERROR]: "error",
};

const endMap: Record<DictationEndReason, DictationEndView> = {
  [DictationEndReason.UNSPECIFIED]: "stopped",
  [DictationEndReason.STOPPED]: "stopped",
  [DictationEndReason.SILENCE]: "silence",
  [DictationEndReason.DISABLED]: "disabled",
  [DictationEndReason.ERROR]: "error",
  [DictationEndReason.DISCARDED]: "discarded",
};

function toMicrophoneView(s: DictationSnapshot): DictationMicrophoneView | null {
  const inputs = s.inputs;
  const pick = s.microphonePick;
  if (!inputs || !pick) return null;
  return {
    devices: inputs.devices.map((d) => ({ uid: d.uid, name: d.name, transport: d.transport })),
    state: pick.state === "avoiding" || pick.state === "named" || pick.state === "missing" ? pick.state : "plain",
    listeningName: pick.name,
    defaultName: pick.defaultName,
    chosenName: inputs.microphoneName,
  };
}

export function toDictationView(s: DictationSnapshot): DictationView {
  const m = s.model;
  const d = m?.download;
  const hw = s.hardware;
  return {
    enabled: s.enabled,
    state: stateMap[s.state],
    model: {
      name: m?.name ?? "",
      sizeBytes: Number(m?.sizeBytes ?? 0n),
      downloaded: m?.downloaded ?? false,
      download: d ? { receivedBytes: Number(d.receivedBytes), totalBytes: Number(d.totalBytes), bytesPerSecond: Number(d.bytesPerSecond) } : null,
    },
    hardware: { chip: hw?.chip ?? "", memoryBytes: Number(hw?.memoryBytes ?? 0n), m1Family: hw?.m1Family ?? false },
    session: s.session ? { id: s.session.id, clientId: s.session.clientId, startedAtMs: ms(s.session.startedAt) ?? 0, stopping: s.session.stopping } : null,
    error: s.error,
    micDenied: s.micDenied,
    accessibility: s.accessibility
      ? { granted: s.accessibility.granted, tapSilent: s.accessibility.tapSilent, paused: s.accessibility.paused, listName: s.accessibility.listName, executable: s.accessibility.executable }
      : null,
    composerTarget: s.composerTarget,
    fieldTarget: s.fieldTarget,
    microphone: toMicrophoneView(s),
  };
}

/** A session event's view; null for a heartbeat (or an event this GUI does not know). */
export function toDictationSessionEventView(e: DictationSessionEvent): DictationSessionEventView | null {
  switch (e.event.case) {
    case "level":
      return { kind: "level", rms: e.event.value.rms };
    case "phrase":
      return { kind: "phrase", text: e.event.value.text };
    case "ended":
      return { kind: "ended", reason: endMap[e.event.value.reason] };
    default:
      return null;
  }
}

/** DictationService.Watch: the snapshot now and on every change; HEARTBEAT for a heartbeat. */
export async function* watchDictation(signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<DictationView | Heartbeat> {
  const c = await conn.client(DictationService);
  for await (const s of c.watch({}, { signal })) yield s.heartbeat ? HEARTBEAT : toDictationView(s);
}

/** DictationService.Session: one session's events, ending after `ended`; HEARTBEAT for a heartbeat. */
export async function* dictationSession(sessionId: string, signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<DictationSessionEventView | Heartbeat> {
  const c = await conn.client(DictationService);
  for await (const e of c.session({ sessionId }, { signal })) {
    if (e.event.case === "heartbeat") {
      yield HEARTBEAT;
      continue;
    }
    const v = toDictationSessionEventView(e);
    if (v) yield v;
  }
}

/** Where a composer's words go, for "Use project names": its thread, or the project of one without a thread. */
export interface DictationPlace {
  threadId?: string | undefined;
  projectId?: string | undefined;
}

/** Opens a session for a composer (its client id); resolves to the session id. */
export async function startDictation(clientId: string, at: DictationPlace = {}, conn: DaemonConnection = daemon): Promise<string> {
  const c = await conn.client(DictationService);
  return (await c.start({ clientId, threadId: at.threadId ?? "", projectId: at.projectId ?? "" })).sessionId;
}

/** An entry of the user's word list. */
export interface DictationTermView {
  spelling: string;
  misheard: string[];
  /** From a correction, not typed by the user. */
  learned: boolean;
}

export function toDictationTermView(t: DictationTerm): DictationTermView {
  return { spelling: t.term, misheard: [...t.misheard], learned: t.learned ?? false };
}

/** dictation.vocabulary.list followed: the word list, the newest term first, now and on every change. It is changed by the dictation.vocabulary.* commands. */
export function watchDictationVocabulary(signal: AbortSignal, conn: DaemonConnection = daemon): AsyncGenerator<DictationTermView[] | Heartbeat> {
  return follow("dictation.vocabulary.list", {}, (v) => v.items.map(toDictationTermView).reverse(), signal, { conn });
}

/** What a correction added to the word list, or changed in it. */
export interface LearnedTermView {
  after: DictationTermView;
  /** The term as it was; null for a new one. */
  before: DictationTermView | null;
}

/** dictation.learn: the user's edits of dictated text, for the daemon to find the words dictation got wrong. */
export async function learnDictationCorrections(corrections: readonly DictationCorrection[], conn: DaemonConnection = daemon): Promise<LearnedTermView[]> {
  const res = await invokeCommand("dictation.learn", WINDOW, { corrections: JSON.stringify(corrections.map(({ written, edited }) => ({ written, edited }))) }, conn);
  const { items = [] } = JSON.parse(res.resultJson || "{}") as { items?: { after: DictationTerm; before?: DictationTerm }[] };
  return items.map((l) => ({ after: toDictationTermView(l.after), before: l.before ? toDictationTermView(l.before) : null }));
}

/** dictation.unlearn: puts back what learnDictationCorrections said, but for a term that has changed since. */
export async function unlearnDictationTerms(learned: readonly LearnedTermView[], conn: DaemonConnection = daemon): Promise<void> {
  const term = (t: DictationTermView): DictationTerm => ({ term: t.spelling, misheard: t.misheard, learned: t.learned });
  const items = learned.map((l) => ({ after: term(l.after), ...(l.before && { before: term(l.before) }) }));
  await invokeCommand("dictation.unlearn", WINDOW, { items: JSON.stringify(items) }, conn);
}

/** Tells the daemon where a hold in this window goes, for the host's hold key: a composer (available), the text field that has the keyboard (field), or neither. */
export async function reportComposerTarget(available: boolean, field: boolean, conn: DaemonConnection = daemon): Promise<void> {
  const c = await conn.client(DictationService);
  await c.report({ composerTarget: { available, field } });
}

/** Ends a session; with flush its last phrase arrives on Session first (bounded by the daemon: 1.5 s). */
export async function stopDictation(sessionId: string, flush: boolean, tail = false, conn: DaemonConnection = daemon): Promise<void> {
  const c = await conn.client(DictationService);
  await c.stop({ sessionId, flush, tail });
}
