/**
 * The app memory in the mock daemon: the entries with provenance, MemoryService's snapshot,
 * the EventService memory source and the memory.* commands. Seeded with four entries: two
 * by threads the mock has (s-1, s-3), one from the user's terminal (no thread) and one by
 * s-gone, a thread no longer in the list (its recorded name shows, "(removed)").
 *
 * Controls (mock/server.ts): POST /__mock/memory?set=empty|seed|long (the entries, as a hand
 * edit; long adds an entry past 500 characters), ?drop=<file>&quiet=1 (a file removed by
 * hand without an event, so an open page is stale). GET /__mock/memory: { entries, calls }.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { type MemoryEventSchema, MemorySnapshotSchema } from "../src/gen/codefoundry/v1/memory_pb";
import { UiIntent_Notify_Level } from "../src/gen/codefoundry/v1/ui_pb";
import { CommandError } from "./errors";
import { type CommandEntry, verb } from "./command";
import { goJSON } from "./goJson";
import { callerThread, goQuote } from "./invoke";
import { wire } from "./pageWire";
import { publicWord } from "./publicValue";
import type { UiIntentInit } from "./world";

export type MemoryEventInit = MessageInitShape<typeof MemoryEventSchema>;
type SnapshotInit = MessageInitShape<typeof MemorySnapshotSchema>;

const MAX_ENTRIES = 40;
const MAX_BYTES = 4096;
const MAX_ENTRY_CHARS = 500;
const DIR = "/Users/dev/.code-foundry/memory";

interface Entry {
  file: string;
  text: string;
  created: Date | null;
  threadId: string;
  threadName: string;
}

const HOUR = 3_600_000;

function seed(now = Date.now()): Entry[] {
  return [
    { file: "never-open-the-side-panel-on-your-own.md", text: "Never open the side panel on your own; tell me and I will open it", created: new Date(now - 2 * HOUR), threadId: "s-1", threadName: "Refactor sidebar tree" },
    { file: "open-prs-as-drafts.md", text: "Open PRs as drafts", created: new Date(now - 26 * HOUR), threadId: "s-3", threadName: "Fix resize race" },
    { file: "explain-git-terms-the-first-time.md", text: "Explain git terms the first time you use them in a thread", created: new Date(now - 3 * 24 * HOUR), threadId: "", threadName: "" },
    { file: "keep-answers-short.md", text: "Keep answers short; one paragraph unless I ask for detail", created: new Date(now - 8 * 24 * HOUR), threadId: "s-gone", threadName: "Usage page polish" },
  ];
}

/** An entry past the 500-character cap, as an import or a hand edit leaves one (no frontmatter). */
function longEntry(): Entry {
  const text = `Always write very detailed commit messages that explain the reasoning ${"and the alternatives you considered ".repeat(18)}`.trim();
  return { file: "always-write-very-detailed-commit-messages-that.md", text, created: null, threadId: "", threadName: "" };
}

const MAX_SLUG = 48;

/** The daemon's latinTable: the common Latin letters with diacritics as a slug keeps them. */
const LATIN = new Map<string, string>(
  "àáâãäåāăą:a çćĉċč:c ďđð:d èéêëēĕėęě:e ĝğġģ:g ĥħ:h ìíîïĩīĭįı:i ĵ:j ķ:k ĺļľŀł:l ñńņňŉ:n òóôõöøōŏő:o ŕŗř:r śŝşšș:s ţťŧț:t ùúûüũūŭůűų:u ŵ:w ýÿŷ:y źżž:z ß:ss æ:ae œ:oe þ:th"
    .split(" ")
    .flatMap((g) => {
      const [letters = "", ascii = ""] = g.split(":");
      return Array.from(letters, (r) => [r, ascii] as [string, string]);
    }),
);

/** The daemon's slug: ASCII letters and digits, every other run a dash, at most 48 bytes (cut at a dash past half way). */
function slug(text: string): string {
  let b = "";
  let dash = false;
  for (const r of text.toLowerCase()) {
    const ascii = LATIN.get(r);
    if ((r >= "a" && r <= "z") || (r >= "0" && r <= "9")) {
      b += r;
      dash = false;
    } else if (ascii !== undefined) {
      b += ascii;
      dash = false;
    } else if (b.length > 0 && !dash) {
      b += "-";
      dash = true;
    }
  }
  let s = b.replace(/-+$/, "");
  if (s.length > MAX_SLUG) {
    s = s.slice(0, MAX_SLUG);
    const i = s.lastIndexOf("-");
    if (i > MAX_SLUG / 2) s = s.slice(0, i);
    s = s.replace(/-+$/, "");
  }
  return s || "entry";
}

/** The daemon's fileName: the first of "<slug>.md", "<slug>-2.md", ... not taken (any case), never memory.md. */
function fileName(text: string, taken: (lower: string) => boolean): string {
  const base = slug(text);
  for (let n = 1; ; n++) {
    const name = n > 1 ? `${base}-${String(n)}.md` : `${base}.md`;
    const k = name.toLowerCase();
    if (!taken(k) && k !== "memory.md") return name;
  }
}

/** A store refusal, as memory.ErrInvalidArgument, ErrNotFound and ErrFull carry it. */
class MemoryStoreError extends Error {
  constructor(
    readonly kind: "invalid" | "notfound" | "full",
    readonly words: string,
  ) {
    super(words);
  }
}

/** The daemon's Normalize: white space runs one space, no leading bullet, no sentence's full stop (an ellipsis stays). */
export function normalize(text: string): string {
  let t = text.split(/\s+/).filter(Boolean).join(" ");
  if (t === "-" || t === "*" || t === "+") return "";
  for (const bullet of ["- ", "* ", "+ "]) {
    if (t.startsWith(bullet)) {
      t = t.slice(bullet.length);
      break;
    }
  }
  if (!t.endsWith("..") && t.endsWith(".")) t = t.slice(0, -1);
  return t.trim();
}

const runes = (s: string) => Array.from(s).length;

/** The daemon's Clean: one line, not empty, a letter or digit, at most 500 characters. */
function clean(text: string): string {
  if (/[\n\r]/.test(text.trim())) throw new MemoryStoreError("invalid", "an entry is one line; add each preference on its own");
  if (text.trim() === "") throw new MemoryStoreError("invalid", "an empty entry");
  const t = normalize(text);
  if (!/[\p{L}\p{Nd}]/u.test(t)) throw new MemoryStoreError("invalid", "an entry needs at least one letter or digit");
  const n = runes(t);
  if (n > MAX_ENTRY_CHARS) throw new MemoryStoreError("invalid", `an entry is at most ${String(MAX_ENTRY_CHARS)} characters and this one has ${String(n)}; say it shorter or split it in two`);
  return t;
}

/** The daemon's Render length: one "- <text>\n" line per entry, in bytes. */
function renderBytes(texts: string[]): number {
  return texts.reduce((n, t) => n + new TextEncoder().encode(`- ${t}\n`).length, 0);
}

const fold = (s: string) => s.toLowerCase();
const entryId = (file: string) => file.replace(/\.md$/i, "");

/** Go's %q of the memory's texts. */
const q = goQuote;

/** An entry as the memory.* commands' JSON shows it (MemoryEntryView). */
interface EntryView {
  index: number;
  id: string;
  text: string;
  created: string;
  thread_id: string;
  thread_name: string;
  injected: boolean;
  left_out: string;
}

/** Who a memory change comes from (memoryCallerInfo): the thread recorded on an added entry, and its label for the toast. */
interface Caller {
  threadId: string;
  threadName: string;
  label: string;
}

export class MockMemory {
  private entries: Entry[] = seed();
  private version = 1;
  readonly calls: string[] = [];

  constructor(
    private readonly deps: {
      publish: (ev: MemoryEventInit) => void;
      emit: (i: UiIntentInit) => void;
      /** The thread for memoryCaller, as thread.list has it: the thread's name and the thread that started it; undefined when the store has none. */
      thread: (id: string) => { name: string; createdBy: string } | undefined;
    },
  ) {}

  reset(): void {
    this.entries = seed();
    this.calls.length = 0;
    this.changed();
  }

  /** The entries with their numbers and whether threads get them (the daemon's markInjected), and the bytes given. */
  private annotated(): { views: EntryView[]; injected: number; bytes: number } {
    // A too-long entry is left out on its own; of the rest, the first within the entry and byte caps.
    let bytes = 0;
    let injected = 0;
    let full = "";
    const views = this.entries.map((e, i): EntryView => {
      const line = renderBytes([e.text]);
      let leftOut = "";
      if (runes(e.text) > MAX_ENTRY_CHARS) leftOut = "too_long";
      else if (full) leftOut = full;
      else if (injected === MAX_ENTRIES) leftOut = full = "entries";
      else if (bytes + line > MAX_BYTES) leftOut = full = "bytes";
      else {
        injected++;
        bytes += line;
      }
      return {
        index: i + 1,
        id: entryId(e.file),
        text: e.text,
        created: e.created ? e.created.toISOString() : "",
        thread_id: e.threadId,
        thread_name: e.threadName,
        injected: leftOut === "",
        left_out: leftOut,
      };
    });
    return { views, injected, bytes };
  }

  snapshot(): SnapshotInit {
    const { views, injected, bytes } = this.annotated();
    const entries = views.map((v, i) => {
      const e = this.entries[i];
      return {
        index: v.index,
        id: v.id,
        text: v.text,
        file: e?.file ?? "",
        ...(e?.created ? { created: timestampFromDate(e.created) } : {}),
        threadId: v.thread_id,
        threadName: v.thread_name,
        injected: v.injected,
        leftOut: v.left_out,
      };
    });
    return { entries, injected, injectedBytes: bytes, maxEntries: MAX_ENTRIES, maxBytes: MAX_BYTES, maxEntryChars: MAX_ENTRY_CHARS, dir: DIR, error: "", version: BigInt(this.version) };
  }

  event(): MemoryEventInit {
    return { snapshot: this.snapshot() };
  }

  json(): { entries: Entry[]; calls: string[] } {
    return { entries: this.entries, calls: this.calls };
  }

  private changed(): void {
    this.version++;
    this.deps.publish(this.event());
  }

  /** AppMemory: what memory.list gives. */
  appMemory() {
    const { entries: _, version: __, error, ...rest } = wire(MemorySnapshotSchema, this.snapshot());
    return { items: this.publicEntries(), ...rest, ...(error ? { error } : {}) };
  }

  /** publicrecord.MemoryEntry: each entry as memory.list has it. */
  publicEntries() {
    return this.annotated().views.map((v, i) => {
      const e = this.entries[i];
      return {
        id: v.id, index: v.index, text: v.text, file: e?.file ?? "",
        ...(e?.created && { createdAt: e.created.toISOString() }), ...(v.thread_id && { threadId: v.thread_id }), ...(v.thread_name && { threadName: v.thread_name }),
        injected: v.injected, ...(v.left_out && { leftOut: publicWord(v.left_out) }),
      };
    });
  }

  private view(file: string): EntryView {
    const at = this.entries.findIndex((e) => e.file === file);
    const v = this.annotated().views[at];
    if (!v) throw new Error(`memory: no entry ${file}`);
    return v;
  }

  /** The store's Add: cleaned text as the last entry, recording by; a duplicate (any case) changes nothing; a cap is ErrFull. */
  private add(raw: string, by: Caller): { file: string; added: boolean } {
    const text = clean(raw);
    const dup = this.entries.find((e) => fold(e.text) === fold(text));
    if (dup) return { file: dup.file, added: false };
    if (this.entries.length >= MAX_ENTRIES) throw new MemoryStoreError("full", `memory is full: it holds at most ${String(MAX_ENTRIES)} entries and has ${String(this.entries.length)}; remove one first`);
    const n = renderBytes([...this.entries.map((e) => e.text), text]);
    if (n > MAX_BYTES) throw new MemoryStoreError("full", `memory is full: it holds at most ${String(MAX_BYTES)} bytes (4 KiB) and would have ${String(n)} with this entry; shorten it or remove one first`);
    const last = Math.max(0, ...this.entries.map((e) => e.created?.getTime() ?? 0));
    const file = fileName(text, (k) => this.entries.some((e) => e.file.toLowerCase() === k));
    this.entries.push({ file, text, created: new Date(Math.max(Date.now(), last + 1)), threadId: by.threadId, threadName: by.threadName });
    this.changed();
    return { file, added: true };
  }

  /** The store's find: digits in range are an index, else the text (normalised, any case), else an id, else the one entry containing ref. */
  private find(ref: string): number {
    const texts = this.entries.map((e) => e.text);
    const digits = /^[0-9]*$/.test(ref);
    if (digits && ref !== "") {
      const n = Number(ref);
      if (n >= 1 && n <= texts.length) return n - 1;
    }
    const exact = fold(normalize(ref));
    const t = texts.findIndex((x) => fold(x) === exact);
    if (t >= 0) return t;
    const id = this.findId(ref);
    if (id >= 0) return id;
    const needle = fold(ref);
    const hits = texts.flatMap((x, i) => (fold(x).includes(needle) ? [i] : []));
    if (hits.length === 1 && hits[0] !== undefined) return hits[0];
    if (hits.length === 0 && digits && texts.length === 0) throw new MemoryStoreError("invalid", `there is no entry ${ref}: the memory is empty`);
    if (hits.length === 0 && digits) throw new MemoryStoreError("invalid", `there is no entry ${ref}: the entries are 1 to ${String(texts.length)}`);
    if (hits.length === 0) throw new MemoryStoreError("notfound", `no entry contains ${q(ref)}`);
    const list = hits.map((i) => `\n  ${String(i + 1)}. ${texts[i] ?? ""}`).join("");
    throw new MemoryStoreError("invalid", `${q(ref)} is in ${String(hits.length)} entries; give the number of one:${list}`);
  }

  private findId(id: string): number {
    return this.entries.findIndex((e) => fold(entryId(e.file)) === fold(id));
  }

  /** memoryCaller: the CLI's thread (no view), none for the user; a thread another thread started is refused. */
  private caller(ctx: UiContext | undefined): Caller {
    const by = callerThread(ctx);
    if (ctx?.activeView || by === "") return { threadId: "", threadName: "", label: "" };
    const t = this.deps.thread(by);
    if (!t) return { threadId: by, threadName: "", label: by };
    if (t.createdBy) {
      throw new ConnectError(
        `memory is written from the user's own threads only: thread ${by} was started by thread ${t.createdBy}; put the preference in your reply to it instead`,
        Code.PermissionDenied,
      );
    }
    return { threadId: by, threadName: t.name, label: t.name || by };
  }

  /** memoryNotify: a thread's change shows in every window; the user's own shows nothing. */
  private notify(c: Caller, title: string): void {
    if (!c.threadId) return;
    this.deps.emit({
      intent: { case: "notify", value: { level: UiIntent_Notify_Level.SUCCESS, title: truncateRunes(title, 120), body: `By thread ${q(c.label)}.`, link: "settings:memory", linkLabel: "Show in Settings" } },
    });
  }

  /**
   * POST /__mock/memory?set=empty|seed|long (long: the seed plus an imported 700-character
   * entry, which threads do not get), or ?drop=<file>&quiet=1: the file removed by hand and
   * no event published, so an open page's list is stale (as before the directory watch).
   */
  control(q: URLSearchParams): { entries: number } {
    const set = q.get("set");
    const drop = q.get("drop");
    if (drop) {
      this.entries = this.entries.filter((e) => e.file !== drop);
      if (q.get("quiet") === "1") return { entries: this.entries.length };
    } else if (set === "empty") this.entries = [];
    else if (set === "seed") this.entries = seed();
    else if (set === "long") this.entries = [...seed(), longEntry()];
    else throw new CommandError("invalid", "set must be empty, seed or long, or drop a file");
    this.changed();
    return { entries: this.entries.length };
  }

  commands(): CommandEntry[] {
    const record = (name: string, a: Record<string, string>) => {
      this.calls.push(`${name} ${JSON.stringify(a)}`);
    };
    return [
      verb("memory.list", {
        run: (_c, a) => {
          record("memory.list", a);
          // One read, which the text shows and --json is; a folder it could not read is the command's failure.
          const m = this.appMemory();
          if (typeof m.error === "string" && m.error) throw new CommandError("unavailable", m.error, true);
          return Promise.resolve({ message: formatMemory(m.items), resultJson: goJSON(m) });
        },
      }),
      verb("memory.add", {
        run: (c, a) => {
          record("memory.add", a);
          const by = this.caller(c);
          const { file, added } = storeCall(() => this.add(a.text ?? "", by));
          const view = this.view(file);
          const entry = this.publicEntries().find((e) => e.id === view.id);
          if (!added) return Promise.resolve({ message: `Already remembered: ${q(view.text)} (nothing changed).`, resultJson: goJSON({ entry, added: false }) });
          this.notify(by, `Remembered: ${view.text}`);
          return Promise.resolve({ message: `Remembered: ${q(view.text)}. ${APPLIES}`, resultJson: goJSON({ entry, added: true }) });
        },
      }),
      verb("memory.remove", {
        run: (c, a) => {
          record("memory.remove", a);
          const ref = (a.entry ?? "").trim();
          const id = (a.id ?? "").trim();
          const all = a.all === "true";
          if (all && (ref !== "" || id !== "")) throw new CommandError("invalid", "give an entry, --id or --all, one of them");
          if (ref !== "" && id !== "") throw new CommandError("invalid", "give the entry or --id, not both");
          if (ref === "" && id === "" && !all) throw new CommandError("invalid", "give an entry's number, its text, --id, or --all");
          const by = this.caller(c);
          if (all) {
            const removed = this.publicEntries();
            const n = this.entries.length;
            if (n === 0) return Promise.resolve({ message: "No preferences to forget.", resultJson: goJSON({ items: removed }) });
            this.entries = [];
            this.changed();
            return Promise.resolve({ message: `Forgot ${String(n)} preference${n === 1 ? "" : "s"}.`, resultJson: goJSON({ items: removed }) });
          }
          const at = storeCall(() => {
            if (!id) return this.find(ref);
            const i = this.findId(id);
            if (i < 0) throw new MemoryStoreError("notfound", `there is no entry ${id} now; it was removed or its file renamed`);
            return i;
          });
          const removed = this.publicEntries()[at];
          this.entries.splice(at, 1);
          this.changed();
          const text = removed?.text ?? "";
          this.notify(by, `Forgot: ${text}`);
          return Promise.resolve({ message: `Forgot: ${q(text)}.`, resultJson: goJSON({ items: removed ? [removed] : [] }) });
        },
      }),
    ];
  }
}

/** memoryApplies: what follows an added entry. */
const APPLIES = "New threads will follow it; threads already open get it on their next message after a restart.";

/** memoryErr: a bad entry or reference is an argument error, no match NotFound, a full memory the command's own failure. */
function storeCall<T>(f: () => T): T {
  try {
    return f();
  } catch (err) {
    if (!(err instanceof MemoryStoreError)) throw err;
    if (err.kind === "invalid") throw new CommandError("invalid", err.words);
    if (err.kind === "notfound") throw new ConnectError(`not found: ${err.words}`, Code.NotFound);
    throw new CommandError("unavailable", err.words, true);
  }
}

/** leftOutWords: why threads do not get an entry (memory.list's leftOut). */
function leftOutWords(reason: string): string {
  if (reason === "too-long") return `longer than ${String(MAX_ENTRY_CHARS)} characters; remove it and say it shorter`;
  if (reason === "entries") return `past the ${String(MAX_ENTRIES)}-entry limit`;
  if (reason === "bytes") return "past the 4 KiB limit";
  return reason;
}

/** formatMemory: memory.list's text, an entry threads do not get marked with why. */
function formatMemory(entries: { index: number; text: string; leftOut?: string }[]): string {
  if (entries.length === 0) return 'No preferences remembered. Add one with: code-foundry memory add "<preference>"';
  return entries.map((e) => `${String(e.index)}. ${e.text}${e.leftOut ? ` [not given to threads: ${leftOutWords(e.leftOut)}]` : ""}`).join("\n");
}

/** truncateRunes: at most max characters, the cut marked with an ellipsis. */
function truncateRunes(s: string, max: number): string {
  const r = Array.from(s);
  if (r.length <= max) return s;
  return `${r.slice(0, max - 1).join("").trim()}…`;
}
