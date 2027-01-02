/**
 * The mock's dictation vocabulary (internal/store/dictation/vocabulary.go): the word list that
 * dictation.vocabulary.list gives, and the dictation.vocabulary.* commands and dictation.learn that
 * change it, with the undos of dictation.learn and dictation.vocabulary.remove (learn.go, remove.go).
 * No answer but those of dictation.vocabulary.list and dictation.learn has a word, nor an undo's label or reason. Which edits teach something
 * is internal/dictate's to say (corrections.go): the mock knows only a new name or term, in capitals, that
 * starts as the words it replaced do.
 *
 *   POST /__mock/dictation/vocabulary?term=kubectl|cube%20cuttle,kube%20control&term=Wails|whales|learned
 *        (the whole list, the newest first; without a term it is emptied)
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { DictationCorrection } from "../src/lib/dictatedText";
import { verb, type CommandEntry } from "./command";
import type { EmitResult } from "./emit";
import { CommandError } from "./errors";
import { Hub } from "./hub";
import { askingThread, blank, given } from "./invoke";
import { plural } from "./areas/lifecycleWords";

export interface Term {
  spelling: string;
  misheard: string[];
  learned: boolean;
}

/** The whole list, the newest first. */
interface ListInit {
  terms: Term[];
}

/** A term that dictation.learn added or changed (command.LearnedDictationTerm). */
interface LearnedTerm {
  after: TermJson;
  before?: TermJson;
}

/** pageapi.DictationTerm. */
interface TermJson {
  term: string;
  misheard: string[];
  learned?: boolean;
}

const toJson = (t: Term): TermJson => ({ term: t.spelling, misheard: t.misheard, ...(t.learned && { learned: true }) });
const fromJson = (t: TermJson): Term => ({ spelling: t.term, misheard: t.misheard, learned: t.learned ?? false });

/** dictation.learn reads at most this many texts (command.MaxDictationCorrections). */
const MAX_CORRECTIONS = 50;

const MAX_TERMS = 500;
const MAX_MISHEARD = 16;
const MAX_LEN = 64;

const clean = (s: string) => s.trim().split(/\s+/).join(" ").normalize("NFC");
/** dictate.TermKey, near enough: lower-case words with one space between them. */
const keyOf = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}\p{M}'’]+/gu) ?? []).join(" ");
const invalid = (why: string) => new ConnectError(`this cannot be in the vocabulary: ${why}`, Code.InvalidArgument);
const taken = () => new ConnectError("another term of the vocabulary is spelled or misheard like that already", Code.FailedPrecondition);
const unknown = () => new ConnectError("no such term in the vocabulary", Code.NotFound);

function checkText(what: string, s: string, least: 1 | 2): void {
  const n = Array.from(keyOf(s).replaceAll(" ", "")).length;
  if (Array.from(s).length > MAX_LEN) throw invalid(`${what} has ${String(MAX_LEN)} characters at most`);
  if (n < least) throw invalid(least === 1 ? `${what} needs a letter or a digit` : `${what} needs 2 letters or digits`);
}

/** What an edit taught, as far as the mock can tell. */
function taught(written: string, edited: string): Term | null {
  const was = written.match(/[\p{L}\p{N}\uFFFC-]+/gu) ?? [];
  const is = edited.match(/[\p{L}\p{N}\uFFFC-]+/gu) ?? [];
  let from = 0;
  while (from < was.length && was[from] === is[from]) from++;
  let end = 0;
  while (end < Math.min(was.length, is.length) - from && was.at(-1 - end) === is.at(-1 - end)) end++;
  const heard = was.slice(from, was.length - end).join(" ");
  const [spelling = "", ...more] = is.slice(from, is.length - end);
  const alike = heard !== "" && heard[0]?.toLowerCase() === spelling[0]?.toLowerCase() && heard.toLowerCase() !== spelling.toLowerCase();
  // Heard as a name it is somebody's, and stays theirs.
  const aName = heard.split(" ").every((w) => /^\p{Lu}\p{Ll}*$/u.test(w));
  return alike && more.length === 0 && from > 0 && /^\p{Lu}[\p{L}\p{N}-]{2,}$/u.test(spelling) ? { spelling, misheard: aName ? [] : [heard], learned: true } : null;
}

/** cleanTerm: t as it is stored, or why it cannot be. */
function cleanTerm(t: Term): Term {
  const spelling = clean(t.spelling);
  checkText("a term", spelling, 1);
  const forms = new Map<string, string>();
  for (const m of t.misheard.map((f) => clean(f.replaceAll(",", " ")))) {
    if (m === "" || m === spelling) continue;
    checkText("a misheard form", m, 2);
    if (!forms.has(keyOf(m))) forms.set(keyOf(m), m);
  }
  return { spelling, misheard: [...forms.values()], learned: t.learned };
}

/** What an undo's way back left: the parts put back, and the ones left as they are (mock/undos.ts). */
interface UndoRan {
  done: string[];
  refused: { part: string; code: string; error: string }[];
}

const ran = (id: string): UndoRan => ({ done: [id], refused: [] });
const refused = (id: string, error: string): UndoRan => ({ done: [], refused: [{ part: id, code: "changed", error }] });
const merge = (all: UndoRan[]): UndoRan => ({ done: all.flatMap((r) => r.done), refused: all.flatMap((r) => r.refused) });
const same = (a: Term, b: Term) => a.spelling === b.spelling && a.learned === b.learned && a.misheard.length === b.misheard.length && a.misheard.every((m, i) => m === b.misheard[i]);

export class MockVocabulary {
  /** The oldest first, as the store has them. */
  private terms: Term[] = [];
  private readonly hub = new Hub<ListInit>();

  /** The texts that dictation.learn saw: the same correction does not teach again. */
  private readonly seen = new Set<string>();

  constructor(
    private readonly deps: {
      enabled: () => boolean;
      learns: () => boolean;
      emit: (view: string) => EmitResult;
      status: () => Promise<unknown>;
      read: (resource: string) => Promise<unknown>;
      /** Records the undo of c's call (mock/undos.ts); its answer's undo_json, undefined for none. */
      undo: (c: UiContext | undefined, command: string, label: string, back: () => Promise<UndoRan>) => string | undefined;
    },
  ) {}

  reset(): void {
    this.seen.clear();
    this.set([]);
  }

  private set(terms: Term[]): void {
    this.terms = terms;
    this.hub.publish(this.list());
  }

  list(): ListInit {
    return { terms: this.terms.toReversed() };
  }

  watch(signal: AbortSignal): AsyncGenerator<ListInit> {
    return this.hub.subscribe(signal, [this.list()]);
  }

  private find(spelling: string): number {
    const s = clean(spelling).toLowerCase();
    return this.terms.findIndex((t) => t.spelling.toLowerCase() === s);
  }

  /** The list with t as entry i (-1: a new one), when nothing of it is heard as another entry. */
  private put(t: Term, i: number): void {
    if ((i < 0 && this.terms.length >= MAX_TERMS) || t.misheard.length > MAX_MISHEARD) {
      throw new ConnectError(`the vocabulary is full (${String(MAX_TERMS)} terms, ${String(MAX_MISHEARD)} misheard forms each)`, Code.FailedPrecondition);
    }
    const others = this.terms.filter((_, j) => j !== i);
    const forms = new Set(others.flatMap((o) => o.misheard.map(keyOf)));
    const keys = new Set([...forms, ...others.map((o) => keyOf(o.spelling))]);
    if (others.some((o) => o.spelling.toLowerCase() === t.spelling.toLowerCase()) || forms.has(keyOf(t.spelling)) || t.misheard.some((m) => keys.has(keyOf(m)))) throw taken();
    this.set(i < 0 ? [...this.terms, t] : this.terms.with(i, t));
  }

  add(given: Term): void {
    const t = cleanTerm({ ...given, learned: false });
    const i = this.find(t.spelling);
    this.put(cleanTerm({ ...t, misheard: [...(this.terms[i]?.misheard ?? []), ...t.misheard] }), i);
  }

  edit(spelling: string, t: Term, keepMisheard: boolean): void {
    const i = this.find(spelling);
    const had = this.terms[i];
    if (!had) throw unknown();
    const now = cleanTerm({ spelling: clean(t.spelling) || had.spelling, misheard: keepMisheard ? had.misheard : t.misheard, learned: false });
    this.put(now, i);
  }

  /** RemoveTerm: the term that went and where, for its undo. */
  remove(spelling: string): { term: Term; at: number } {
    const i = this.find(spelling);
    const term = this.terms[i];
    if (!term) throw unknown();
    this.set(this.terms.toSpliced(i, 1));
    return { term, at: i };
  }

  /** RestoreTerm: the term back where it was, only while nothing has its spelling or a form of it. */
  private restore(r: { term: Term; at: number }): UndoRan {
    const now = this.terms[this.find(r.term.spelling)];
    if (now) return same(now, r.term) ? ran("1") : refused("1", "the word is in the vocabulary again, changed");
    try {
      this.put(r.term, -1);
    } catch {
      return refused("1", "another word has its spelling or a misheard form now");
    }
    const t = this.terms.at(-1);
    if (t) this.set([...this.terms.slice(0, -1)].toSpliced(Math.min(r.at, this.terms.length - 1), 0, t));
    return ran("1");
  }

  /** dictation.learn: what the list cannot take is left out without a word, and a text seen before teaches nothing again. One item a term. */
  learn(corrections: readonly DictationCorrection[]): LearnedTerm[] {
    if (!this.deps.enabled() || !this.deps.learns()) return [];
    const out: LearnedTerm[] = [];
    for (const { written, edited } of corrections) {
      const key = `${written}\0${edited}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      const t = taught(written, edited);
      if (!t) continue;
      const i = this.find(t.spelling);
      const before = this.terms[i];
      try {
        const now = cleanTerm(before ? { ...before, misheard: [...before.misheard, ...t.misheard] } : t);
        if (before && now.misheard.length === before.misheard.length) continue;
        this.put(now, i);
        const j = out.findIndex((l) => l.after.term.toLowerCase() === now.spelling.toLowerCase());
        if (j >= 0) out[j] = { ...out[j], after: toJson(now) };
        else out.push({ after: toJson(now), ...(before && { before: toJson(before) }) });
      } catch {
        continue;
      }
    }
    return out;
  }

  /** Unlearn: the part id of l back as it was, or gone for a new one, while it stands as learning left it. */
  private unlearn(id: string, l: LearnedTerm): UndoRan {
    const i = this.find(l.after.term);
    const now = this.terms[i];
    if (!now || !same(now, fromJson(l.after))) {
      const b = l.before && this.terms[this.find(l.before.term)];
      return (!l.before && !now) || (b && l.before && same(b, fromJson(l.before))) ? ran(id) : refused(id, "the word has changed since");
    }
    if (!l.before) {
      this.set(this.terms.toSpliced(i, 1));
      return ran(id);
    }
    try {
      this.put(cleanTerm(fromJson(l.before)), i);
    } catch {
      return refused(id, "another word has its spelling or a misheard form now");
    }
    return ran(id);
  }

  control(q: URLSearchParams): Record<string, unknown> {
    this.set(
      q
        .getAll("term")
        .map((t) => {
          const [spelling = "", misheard = "", mark = ""] = t.split("|");
          return cleanTerm({ spelling, misheard: misheard.split(","), learned: mark === "learned" });
        })
        .toReversed(),
    );
    return { terms: this.terms };
  }

  commands(): CommandEntry[] {
    const when = this.deps.enabled;
    const whyUnavailable = () => "dictation is off (Settings → Dictation)";
    const result = async (message: string) => ({ message, resultJson: JSON.stringify(await this.deps.status()) });
    const forms = (a: Record<string, string>) => (a.misheard ? a.misheard.split("\n") : []);
    return [
      verb("dictation.vocabulary.list", {
        run: async () => {
          const out = (await this.deps.read("dictation.vocabulary.list")) as { items: { term: string; misheard: string[]; learned?: boolean }[] };
          const lines = out.items.map((t) => t.term + (t.misheard.length ? ` (misheard as ${t.misheard.join(", ")})` : "") + (t.learned ? " [learned]" : ""));
          return { message: lines.length ? lines.join("\n") : "the dictation vocabulary is empty", resultJson: JSON.stringify(out) };
        },
      }),
      verb("dictation.vocabulary.add", {
        when,
        whyUnavailable,
        run: (c: UiContext | undefined, a) => {
          const term = (a.term ?? "").trim();
          if (term === "") {
            if (given(c, "misheard", a) || a.replaces !== undefined) throw new CommandError("invalid", "term: give the term");
            if (askingThread(c)) throw new CommandError("invalid", "term: give the term");
            return this.deps.emit("dictation.vocabulary.add").cliResult(c).then((out) => ({ message: typeof out === "string" ? out : out.message, resultJson: "" })); // nothing is added yet
          }
          const old = (a.replaces ?? "").trim();
          if (old !== "") {
            const changed = given(c, "misheard", a) || blank(c, "misheard");
            this.edit(old, { spelling: term, misheard: forms(a), learned: false }, !changed);
            return result("changed in the dictation vocabulary");
          }
          this.add({ spelling: term, misheard: forms(a), learned: false });
          return result("added to the dictation vocabulary");
        },
      }),
      // The window's alone: a text that is no JSON list is refused without being quoted.
      verb("dictation.learn", {
        run: (c, a) => {
          let texts: unknown;
          try {
            texts = JSON.parse(a.corrections ?? "");
          } catch {
            texts = null;
          }
          if (!Array.isArray(texts)) throw new CommandError("invalid", 'corrections: want a JSON list of {"written": "...", "edited": "..."}');
          const items = this.learn((texts as Partial<DictationCorrection>[]).slice(0, MAX_CORRECTIONS).map((t) => ({ written: t.written ?? "", edited: t.edited ?? "" })));
          // commands_dictation_undo.go learnUndo: a part for each term, the ordinals its ids.
          const undoJson = items.length
            ? this.deps.undo(c, "dictation.learn", "Learned from your corrections", () => Promise.resolve(merge(items.map((l, i) => this.unlearn(String(i + 1), l)))))
            : undefined;
          return Promise.resolve({ message: items.length ? `learned ${plural(items.length, "term")}` : "learned nothing", resultJson: JSON.stringify({ items }), ...(undoJson && { undoJson }) });
        },
      }),
      verb("dictation.vocabulary.remove", {
        when,
        whyUnavailable,
        run: async (c, a) => {
          const gone = this.remove(a.term ?? "");
          const undoJson = this.deps.undo(c, "dictation.vocabulary.remove", "Removed a word from the vocabulary", () => Promise.resolve(this.restore(gone)));
          return { ...(await result("removed from the dictation vocabulary")), ...(undoJson && { undoJson }) };
        },
      }),
    ];
  }
}
