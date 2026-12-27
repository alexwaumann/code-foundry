/**
 * A fake DictationService for unit tests (stores/dictation.ts and the components that use
 * it), standing in for @/api/dictation's Watch, Session, Start and Stop:
 *
 *   vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));
 *
 * `publish` sends a snapshot to every open Watch (and to the next one opened); `phrase`
 * and `end` drive the open session. Every Start and Stop is recorded in `calls` as the
 * mock daemon does ("start <client>", "stop <session> <flush>"). Stop ends the session
 * ("stopped"), after the flush phrase when one is set; Start answers at once unless
 * `holdStart` made it wait.
 */
import { act, fireEvent } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import type { DictationEndView, DictationPlace, DictationSessionEventView, DictationTermView, DictationView, LearnedTermView } from "@/api/dictation";
import type { DictationCorrection } from "@/lib/dictatedText";
import type { Heartbeat } from "@/api/stream";

/** A pushable stream: what a test pushes, the iterator yields; it ends on end() or the signal. */
class Channel<T> {
  private queue: T[] = [];
  private wake: (() => void) | null = null;
  private done = false;

  push(v: T): void {
    if (this.done) return;
    this.queue.push(v);
    this.wake?.();
  }

  end(): void {
    this.done = true;
    this.wake?.();
  }

  get ended(): boolean {
    return this.done;
  }

  async *iterate(signal: AbortSignal): AsyncGenerator<T> {
    const onAbort = () => {
      this.end();
    };
    signal.addEventListener("abort", onAbort);
    try {
      for (;;) {
        const next = this.queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (this.done || signal.aborted) return;
        await new Promise<void>((r) => {
          this.wake = r;
        });
        this.wake = null;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

/** A snapshot: dictation on, the model downloaded, ready, on an M4 Pro (the mock's default). */
export function dictationSnap(o: Partial<Omit<DictationView, "model" | "hardware">> & { model?: Partial<DictationView["model"]>; hardware?: Partial<DictationView["hardware"]> } = {}): DictationView {
  const { model, hardware, ...rest } = o;
  return {
    enabled: true,
    state: "ready",
    session: null,
    error: "",
    micDenied: false,
    accessibility: null,
    microphone: null,
    composerTarget: false,
    fieldTarget: false,
    ...rest,
    model: { name: "ggml-large-v3-turbo-q8_0.bin", sizeBytes: 874_188_075, downloaded: true, download: null, ...model },
    hardware: { chip: "Apple M4 Pro", memoryBytes: 48 * 2 ** 30, m1Family: false, ...hardware },
  };
}

interface Session {
  id: string;
  clientId: string;
  events: Channel<DictationSessionEventView>;
}

const watchers = new Set<Channel<DictationView>>();
const termWatchers = new Set<Channel<DictationTermView[]>>();
let terms: DictationTermView[] = [];
const sessions = new Map<string, Session>();
let latest: DictationView | null = null;
let nextId = 1;
let flushPhrase = "";
let tailsHeld = false;
let startGate: Promise<void> | null = null;

function lastSession(): string {
  return [...sessions.keys()].at(-1) ?? "";
}

function phrase(text: string, sessionId = lastSession()): void {
  sessions.get(sessionId)?.events.push({ kind: "phrase", text });
}

function end(reason: DictationEndView = "stopped", sessionId = lastSession()): void {
  const s = sessions.get(sessionId);
  if (!s) return;
  s.events.push({ kind: "ended", reason });
  s.events.end();
  sessions.delete(sessionId);
}

const calls: string[] = [];
const places: DictationPlace[] = [];
const composerReports: boolean[] = [];
const corrections: DictationCorrection[] = [];
let taught: LearnedTermView[] = [];
const unlearned: (readonly LearnedTermView[])[] = [];
const fieldReports: boolean[] = [];

interface FakeDictation {
  /** "start <client>", "stop <session> <flush>" (and " tail" for a release), in order. */
  readonly calls: readonly string[];
  /** Where each Start's words go. */
  readonly places: readonly DictationPlace[];
  /** What the store reported with reportComposerTarget, in order. */
  readonly composerReports: readonly boolean[];
  /** What the composers sent to learn from. */
  readonly corrections: readonly DictationCorrection[];
  /** What each learnDictationCorrections answers (nothing by default). */
  teach(t: LearnedTermView[]): void;
  /** What each unlearnDictationTerms took back. */
  readonly unlearned: readonly (readonly LearnedTermView[])[];
  /** The `field` of each of those reports. */
  readonly fieldReports: readonly boolean[];
  /** Sends a snapshot to every open Watch; one opened later starts with it. */
  publish(s: DictationView): void;
  /** The word list, sent to every open dictation.vocabulary.list watch; one opened later starts with it. */
  publishTerms(t: DictationTermView[]): void;
  /** Whether a dictation.vocabulary.list watch is open. */
  readonly termsWatched: boolean;
  /** The phrase Stop with flush sends before the session ends. */
  setFlushPhrase(text: string): void;
  /** Start waits until the returned release is called (the model loading). */
  holdStart(): () => void;
  /** A Stop with tail leaves the session open until another Stop, as a tail does. */
  holdTails(): void;
  /** The open session's id (the last one started). */
  readonly sessionId: string;
  phrase(text: string, sessionId?: string): void;
  end(reason?: DictationEndView, sessionId?: string): void;
  reset(): void;
}

export const fakeDictation: FakeDictation = {
  calls,
  places,
  composerReports,
  fieldReports,
  corrections,
  unlearned,
  teach(t) {
    taught = t;
  },
  publish(s) {
    latest = s;
    for (const w of watchers) w.push(s);
  },
  publishTerms(t) {
    terms = t;
    for (const w of termWatchers) w.push(t);
  },
  get termsWatched() {
    return [...termWatchers].some((w) => !w.ended);
  },
  setFlushPhrase(text) {
    flushPhrase = text;
  },
  holdTails() {
    tailsHeld = true;
  },
  holdStart() {
    let release: () => void = () => undefined;
    startGate = new Promise<void>((r) => {
      release = r;
    });
    return () => {
      startGate = null;
      release();
    };
  },
  get sessionId() {
    return lastSession();
  },
  phrase,
  end,
  reset() {
    for (const w of watchers) w.end();
    watchers.clear();
    for (const w of termWatchers) w.end();
    termWatchers.clear();
    terms = [];
    for (const s of sessions.values()) s.events.end();
    sessions.clear();
    latest = null;
    nextId = 1;
    flushPhrase = "";
    tailsHeld = false;
    startGate = null;
    calls.length = 0;
    places.length = 0;
    composerReports.length = 0;
    fieldReports.length = 0;
    corrections.length = 0;
    taught = [];
    unlearned.length = 0;
  },
};

/** The @/api/dictation functions the store calls, over the fake. */
export const fakeDictationApi = {
  watchDictation(signal: AbortSignal): AsyncGenerator<DictationView | Heartbeat> {
    const ch = new Channel<DictationView>();
    watchers.add(ch);
    if (latest) ch.push(latest);
    return ch.iterate(signal);
  },

  watchDictationVocabulary(signal: AbortSignal): AsyncGenerator<DictationTermView[] | Heartbeat> {
    const ch = new Channel<DictationTermView[]>();
    termWatchers.add(ch);
    ch.push(terms);
    return ch.iterate(signal);
  },

  dictationSession(sessionId: string, signal: AbortSignal): AsyncGenerator<DictationSessionEventView | Heartbeat> {
    const s = sessions.get(sessionId);
    if (!s) {
      const none = new Channel<DictationSessionEventView>();
      none.end();
      return none.iterate(signal);
    }
    return s.events.iterate(signal);
  },

  learnDictationCorrections(sent: readonly DictationCorrection[]): Promise<LearnedTermView[]> {
    corrections.push(...sent);
    return Promise.resolve(taught);
  },

  unlearnDictationTerms(learned: readonly LearnedTermView[]): Promise<void> {
    unlearned.push(learned);
    return Promise.resolve();
  },

  reportComposerTarget(available: boolean, field = false): Promise<void> {
    composerReports.push(available);
    fieldReports.push(field);
    return Promise.resolve();
  },

  async startDictation(clientId: string, at: DictationPlace = {}): Promise<string> {
    calls.push(`start ${clientId}`);
    places.push(at);
    if (startGate) await startGate;
    // As the daemon does: the same client starting again gets its open session back.
    for (const s of sessions.values()) if (s.clientId === clientId) return s.id;
    const id = `dict-${String(nextId++)}`;
    sessions.set(id, { id, clientId, events: new Channel() });
    return id;
  },

  stopDictation(sessionId: string, flush: boolean, tail = false): Promise<void> {
    calls.push(`stop ${sessionId} ${String(flush)}${tail ? " tail" : ""}`);
    if (tail && tailsHeld) return Promise.resolve();
    if (flush && flushPhrase) phrase(flushPhrase, sessionId);
    end("stopped", sessionId);
    return Promise.resolve();
  },
};

/** Types over a word of a prompt or a field, as the user's correction does. */
export function typeOver(el: HTMLElement, word: string, typed: string): void {
  const { editor } = el as HTMLElement & { editor?: Editor };
  if (!editor) {
    fireEvent.change(el, { target: { value: (el as HTMLTextAreaElement).value.replace(word, typed) } });
    return;
  }
  act(() => {
    editor.state.doc.descendants((n, pos) => {
      const at = n.isText ? (n.text ?? "").indexOf(word) : -1;
      if (at >= 0) editor.view.dispatch(editor.state.tr.insertText(typed, pos + at, pos + at + word.length));
    });
  });
}
