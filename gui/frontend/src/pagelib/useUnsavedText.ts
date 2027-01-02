import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { client } from "./client";
import type { CodeEdit } from "./Code";
import type { FileTarget, FileWritten, UnsavedText } from "./operations";
import type { PageResult } from "./result";
import type { FileState, FileText } from "./useFile";

/** How long typing rests before the text is handed in. */
const HAND_IN_MS = 300;

export interface UnsavedTextOptions {
  /** Nothing is at the path, and a save makes the file: the text starts empty (the location's `create`). */
  create?: boolean;
}

/** What `useUnsavedText` has of the file of the view's own File tab. */
export interface UnsavedTextState {
  /** Until the file and what Code Foundry holds of it are known. */
  loading: boolean;
  /** What the editor starts from: what the user typed and Code Foundry holds, else the file. */
  text: string;
  /**
   * For `Code`, which is then the editor of `text`. Null while the file is no text to start an
   * edit on and nothing typed is held: a part of a larger file, a binary file, or one that is not
   * UTF-8, whose � would be written back over it. `Code` then only shows `text`.
   */
  edit: CodeEdit | null;
  /** What the user typed is not the file as it was where they began: the tab has a dot. */
  unsaved: boolean;
  /**
   * Another tab or window of the file has newer text, which Code Foundry holds: this one hands
   * nothing in until the user takes that (`takeNewer`) or puts theirs over it (`keepMine`).
   */
  behind: boolean;
  /**
   * The file changed on disk ("changed") or went ("deleted") since the text was typed over it:
   * a save answers so until the user writes over it (`overwrite`) or takes the file (`discard`).
   * "uneditable" when it changed into what no edit starts on, as `edit` is null for: `overwrite`
   * still writes the text over it, and `discard` leaves no editor.
   */
  conflict: "changed" | "deleted" | "uneditable" | null;
  /** Why the last hand-in, save or discard failed, as a sentence, until one goes through. */
  failure: string | null;
  /** A save, a discard or the text of another tab is on its way. */
  busy: boolean;
  /**
   * Writes the text to the file, from a click or a key press: it is handed in first, as it is
   * now. With `tell`, the request in the tab's location (`ask.id`) is answered once the save
   * stood; with `saved` too (`ask.saved`), nothing is written, as the user saved since. The
   * answer is "file.write"'s; with nothing unsaved and nothing to make or tell, it is ok with
   * null and nothing is written.
   */
  save(options?: { tell?: string; saved?: boolean }): Promise<PageResult<FileWritten | null>>;
  /** With `conflict`: writes the text over the file as it is now, or makes it again. */
  overwrite(): Promise<PageResult<FileWritten | null>>;
  /** Drops what the user typed, from a click or a key press: the document starts over on the file. */
  discard(): Promise<PageResult<null>>;
  /** With `behind`: the newer text of the other tab is the document now. */
  takeNewer(): Promise<void>;
  /** With `behind`: this text is handed in over the newer one. */
  keepMine(): Promise<void>;
}

/** The file as last read: its etag, "" when nothing is there, and its text. */
interface Disk {
  etag: string;
  text: string;
  /**
   * The text is the whole file as it is, so that an edit may start on it: not a part, not a binary
   * file, no � for what is not UTF-8. Nothing at the path is, as empty text.
   */
  whole: boolean;
}

/**
 * `unheld`: Code Foundry does not hold the document as it is: it was typed since the last hand-in
 * was answered, or that hand-in did not reach it, which holds other text or none.
 */
type Shown = Pick<UnsavedTextState, "loading" | "text" | "unsaved" | "behind" | "conflict" | "failure" | "busy"> & { revision: number; editor: boolean; unheld: boolean };

const failure = (error: string): PageResult<never> => ({ ok: false, code: "failed", error });

/**
 * The client as the app's page host gives it, with what only this hook uses (pageClient.js
 * unheldText): the mark, and how the host has the text handed in before it asks about a close.
 */
type UnheldClient = typeof client & { unheldText?: (handIn: () => Promise<boolean>) => () => void };

/**
 * The protocol of the view's text with Code Foundry, for one file (reference/files.md, "Editing
 * in a File tab"). Each call waits for the one before, so a save goes after the hand-in of what
 * it saves.
 */
class Edit {
  readonly #target: FileTarget;
  readonly #create: boolean;
  #shown: Shown = { loading: true, text: "", unsaved: false, behind: false, conflict: null, failure: null, busy: false, revision: 0, editor: false, unheld: false };
  #tell = () => {};
  #disk: Disk | null = null;
  /** What Code Foundry held when the view started, null for nothing, undefined until it answered. */
  #held: UnsavedText | null | undefined;
  #started = false;
  /** The file's etag that the text is typed over, "" for none. */
  #base = "";
  /** The file's text at #base, when it is known. */
  #baseText: string | null = null;
  /** What the editor has now. */
  #doc = "";
  /** The etag of what Code Foundry holds of this view, and the text that is: null for none. */
  #etag: string | null = null;
  #sent: string | null = null;
  /** A hand-in whose answer did not come: Code Foundry may have it all the same. */
  #lost: string | null = null;
  /** Why the last hand-in did not reach Code Foundry, which a save says: null when it did. */
  #unreached: string | null = null;
  /**
   * A text that Code Foundry refused, as it would each time: it goes again only once more is typed
   * or the host asks, never by itself. It stays here, unsaved, and the view says so.
   */
  #refused: string | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #chain: Promise<unknown> = Promise.resolve();
  #ended = false;
  /** The file changed while a save, a discard or the other text was on its way: it is followed once that ends. */
  #missed = false;
  /** Whether the file's version `etag` is text that may be edited, as "file.stat" said last; "failed" when it could not say. */
  #stat: { etag: string; editable: boolean } | "failed" | null = null;
  /** A read with � in it, until "file.stat" says whether they are the file's own. */
  #unsure: FileState<FileText> | null = null;
  /** The mark of text that only this view has (pageClient.js unheldText), while it is on. */
  #mark: (() => void) | null = null;

  constructor(target: FileTarget, create: boolean) {
    this.#target = target;
    this.#create = create;
  }

  get = () => this.#shown;

  subscribe = (tell: () => void) => {
    this.#tell = tell;
    let live = true;
    void client.read("file.unsaved", this.#target).then((r) => {
      if (!live) return;
      this.#held = r.ok ? r.data : null;
      this.#start();
    });
    // Code Foundry holds nothing of the text while the file is still the version it is typed over:
    // it restarted, or the answer to a hand-in was lost on the way and it never had it. It is
    // handed in again at once.
    const unwatch = client.watch("file.stat", this.#target, (r) => {
      this.#stat = r.ok ? { etag: r.data.etag ?? "", editable: r.data.editable } : "failed";
      if (this.#unsure) this.file(this.#unsure);
      if (!r.ok || r.data.unsaved || !this.#shown.unsaved || this.#shown.behind || this.#shown.busy || (r.data.etag ?? "") !== this.#base) return;
      if (this.#doc === this.#refused) return;
      this.#sent = null;
      void this.#inTurn(() => this.#handIn());
    }, { select: ["unsaved", "etag", "editable"] });
    return () => {
      live = false;
      unwatch();
      this.#tell = () => {};
    };
  };

  /** The file as `useFile` has it now. */
  file(state: FileState<FileText>): void {
    this.#unsure = null;
    const disk = this.#diskOf(state);
    if (disk === undefined) this.#unsure = state;
    if (!disk || (this.#disk?.etag === disk.etag && this.#disk.text === disk.text && this.#disk.whole === disk.whole)) return;
    this.#disk = disk;
    if (!this.#started) {
      this.#start();
      return;
    }
    if (this.#shown.busy) {
      this.#missed = true;
      return;
    }
    this.#follow();
  }

  /** The file in `state`: null until it is known, undefined until "file.stat" says whether its � are its own. */
  #diskOf(state: FileState<FileText>): Disk | null | undefined {
    if (state.code === "not-found") return { etag: "", text: "", whole: true };
    const data = state.data;
    if (!data) return null;
    let whole = data.whole && !data.binary;
    // What is not UTF-8 reads as �, which a file may hold as text too. Only such a file is
    // editable (internal/fsx/editable.go), so that the save does not write � over what it was.
    if (whole && data.text.includes("\uFFFD")) {
      const stat = this.#stat;
      if (stat === null || (stat !== "failed" && stat.etag !== data.etag)) return undefined;
      whole = stat !== "failed" && stat.editable;
    }
    return { etag: data.etag, text: data.text, whole };
  }

  /** The file is #disk now: nothing typed follows it, and what was typed says that it moved on. */
  #follow(): void {
    if (!this.#disk) return;
    if (!this.#shown.unsaved) this.#onDisk();
    else this.#set({ conflict: this.#conflictOver() });
  }

  /** What was on its way is done: a change of the file meanwhile is followed now. */
  #idle(change: Partial<Shown> = {}): void {
    this.#set({ ...change, busy: false });
    if (!this.#missed) return;
    this.#missed = false;
    this.#follow();
  }

  /** The view is up. The stop is for when it goes: what has not been handed in goes then. */
  readonly mount = () => {
    this.#ended = false;
    this.#marked();
    return () => {
      this.#ended = true;
      this.#marked();
      if (this.#timer === undefined) return;
      clearTimeout(this.#timer);
      this.#timer = undefined;
      void this.#inTurn(() => this.#handIn());
    };
  };

  readonly change = (text: string) => {
    if (!this.#shown.editor) return;
    this.#doc = text;
    // Until its hand-in is answered, what was typed is only here: a close a moment after asks first.
    this.#set({ unsaved: this.#baseText === null || text !== this.#baseText, unheld: text !== this.#sent });
    if (this.#shown.behind) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#inTurn(() => this.#handIn());
    }, HAND_IN_MS);
  };

  /**
   * Hands in what is typed now, without waiting for typing to rest: the host asks so before a
   * close. Whether Code Foundry has it.
   */
  readonly handInNow = (): Promise<boolean> => {
    this.#cancel();
    return this.#inTurn(() => this.#handIn());
  };

  readonly save = (options: { tell?: string; saved?: boolean } = {}) => this.#write(options, false);
  readonly overwrite = () => this.#write({}, true);

  readonly discard = async (): Promise<PageResult<null>> => {
    this.#cancel();
    this.#set({ busy: true });
    return this.#inTurn(async () => {
      const r = this.#etag !== null && this.#etag !== this.#base ? await client.invoke("file.discard", { ...this.#target, etag: this.#etag }) : null;
      if (r && !r.ok) {
        this.#idle({ failure: `Could not drop the edits: ${r.error}` });
        return { ok: false, code: r.code, error: r.error };
      }
      this.#etag = this.#sent = null;
      this.#onDisk();
      return { ok: true, data: null };
    });
  };

  readonly takeNewer = async () => {
    this.#cancel();
    this.#set({ busy: true });
    await this.#inTurn(async () => {
      const r = await client.read("file.unsaved", this.#target);
      if (r.ok) {
        this.#etag = r.data.etag;
        this.#sent = r.data.text;
        const base = r.data.base ?? "";
        this.#over(r.data.text, base, this.#disk?.whole && this.#disk.etag === base ? this.#disk.text : null);
      } else if (r.code === "not-found") {
        // The other text went meanwhile: the file is what there is.
        this.#etag = this.#sent = null;
        this.#onDisk();
      } else this.#idle({ failure: `Could not take the other text: ${r.error}` });
    });
  };

  readonly keepMine = async () => {
    this.#set({ busy: true });
    await this.#inTurn(async () => {
      const r = await client.read("file.unsaved", this.#target);
      if (r.ok) this.#etag = r.data.etag;
      else if (r.code === "not-found") this.#etag = null;
      else {
        this.#idle({ failure: `Could not hand the text in: ${r.error}` });
        return;
      }
      this.#sent = null;
      this.#idle({ behind: false });
      await this.#handIn();
    });
  };

  #start(): void {
    const disk = this.#disk;
    if (this.#started || this.#held === undefined || !disk) return;
    this.#started = true;
    const held = this.#held;
    if (held) {
      this.#etag = held.etag;
      this.#sent = held.text;
      this.#base = held.base ?? "";
      this.#baseText = disk.whole && disk.etag === this.#base ? disk.text : null;
      this.#doc = held.text;
      this.#set({ loading: false, editor: true, text: held.text, unsaved: true, conflict: this.#conflictOver() });
    } else {
      this.#base = disk.etag;
      this.#baseText = disk.whole ? disk.text : null;
      this.#doc = disk.text;
      this.#set({ loading: false, editor: disk.whole, text: disk.text, unsaved: false });
    }
  }

  /** The document starts over on the file as it is now, or is none while that is no text to edit. */
  #onDisk(): void {
    const disk = this.#disk ?? { etag: "", text: "", whole: true };
    if (disk.whole) {
      this.#over(disk.text, disk.etag, disk.text);
      return;
    }
    this.#base = disk.etag;
    this.#baseText = null;
    this.#doc = disk.text;
    this.#missed = false;
    this.#set({ editor: false, text: disk.text, unsaved: false, behind: false, conflict: null, failure: null, busy: false, unheld: false, revision: this.#shown.revision + 1 });
  }

  /** The document starts over on `text`, typed over the file's version `base`. */
  #over(text: string, base: string, baseText: string | null): void {
    this.#base = base;
    this.#baseText = baseText;
    this.#doc = text;
    const unsaved = baseText === null || text !== baseText;
    // It starts on the file as it is now, or says that it moved on.
    this.#missed = false;
    this.#set({ editor: true, text, unsaved, behind: false, conflict: unsaved ? this.#conflictOver() : null, failure: null, busy: false, unheld: false, revision: this.#shown.revision + 1 });
  }

  /** Whether the file moved on from the version the text is typed over. */
  #conflictOver(): Shown["conflict"] {
    const disk = this.#disk;
    if (!disk || disk.etag === this.#base) return null;
    return disk.etag === "" ? "deleted" : disk.whole ? "changed" : "uneditable";
  }

  #cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #inTurn<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(job, job);
    this.#chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Hands the document in as it is now, over what Code Foundry holds of this view, else over the
   * file's version. Whether Code Foundry has it.
   */
  async #handIn(): Promise<boolean> {
    const text = this.#doc;
    this.#unreached = null;
    if (this.#shown.behind) return false;
    if (text === this.#sent || (this.#etag === null && !this.#shown.unsaved && !this.#create)) {
      if (this.#shown.unheld) this.#set({ unheld: false });
      return true;
    }
    const over = this.#etag ?? this.#base;
    const r = await client.invoke("file.edit", { ...this.#target, text, ...(over && { etag: over }) });
    if (r.ok && r.data) {
      this.#etag = r.data.etag;
      this.#sent = text;
      this.#lost = null;
      this.#refused = null;
      // What was typed while it was on its way is not held yet: its own hand-in follows.
      const unheld = this.#doc !== text;
      if (this.#shown.failure !== null || this.#shown.unheld !== unheld) this.#set({ failure: null, unheld });
      return true;
    }
    if (!r.ok && r.code === "changed") {
      // Its own text is what Code Foundry holds: a hand-in whose answer did not come, or its text
      // that the window handed in again for it after a restart. It goes on from there.
      const held = await client.read("file.unsaved", this.#target);
      const own = held.ok && [this.#lost, this.#sent, text].includes(held.data.text);
      if (held.ok && own && (held.data.base ?? "") === this.#base) {
        this.#etag = held.data.etag;
        this.#sent = held.data.text;
        this.#lost = null;
        return this.#handIn();
      }
      this.#set({ behind: true, unheld: true });
      return false;
    }
    if (!r.ok && (r.code === "unavailable" || r.code === "timeout" || r.code === "cancelled")) {
      // Code Foundry may have taken it: if so, the next hand-in is refused as over an older one.
      this.#lost = text;
      this.#sent = null;
      this.#unreached = r.error;
      if (!this.#ended) this.#set({ unheld: true });
      return false;
    }
    if (r.ok) return false;
    this.#refused = text;
    if (!this.#ended) this.#set({ failure: `Only this view has these edits: ${r.error}`, unheld: true });
    return false;
  }

  async #write({ tell, saved }: { tell?: string; saved?: boolean }, over: boolean): Promise<PageResult<FileWritten | null>> {
    this.#cancel();
    this.#set({ busy: true });
    return this.#inTurn(async () => {
      if (tell && saved) {
        const r = await client.invoke("file.write", { ...this.#target, tell, saved: true });
        this.#idle();
        return r;
      }
      let text = this.#doc;
      const making = this.#create && this.#base === "";
      if (!over && !this.#shown.unsaved && !making) {
        this.#idle();
        return { ok: true, data: null };
      }
      const handedIn = async () => {
        if (await this.#handIn()) return true;
        // One that did not reach Code Foundry says why, as a write that failed does, and the text stays.
        this.#idle(this.#unreached !== null && !this.#shown.behind ? { failure: `Could not save: ${this.#unreached}` } : {});
        return false;
      };
      const notHandedIn = () => failure(this.#shown.behind ? "another tab or window has newer text of the file" : (this.#unreached ?? this.#shown.failure ?? "the text could not be handed in"));
      if (!(await handedIn())) return notHandedIn();
      const disk = this.#disk;
      const how = over ? (disk?.etag ? { etag: disk.etag } : { create: true }) : this.#base === "" ? { create: true } : {};
      // The file as it was known when the save went: what file() hears after it is newer.
      let sentOn = disk;
      const write = () => client.invoke("file.write", { ...this.#target, ...how, ...(tell && { tell }) });
      let r = await write();
      if (!r.ok && r.code === "changed") {
        // The file is not the version the text is typed over any more: the user says what wins.
        const stat = await client.read("file.stat", this.#target);
        if (stat.ok) {
          // A version that is not yet read is no text to start over on, until file() has it.
          const etag = stat.data.exists ? (stat.data.etag ?? "") : "";
          if (this.#disk?.etag !== etag) this.#disk = { etag, text: "", whole: etag === "" };
        }
        const conflict = this.#conflictOver();
        if (conflict) {
          this.#idle({ conflict });
          return r;
        }
        // Or it is, and Code Foundry let go of the text since it was handed in: it restarted
        // before the watch said so. Handed in again, it is saved after all.
        this.#sent = null;
        text = this.#doc;
        if (!(await handedIn())) return notHandedIn();
        sentOn = this.#disk;
        r = await write();
      }
      if (r.ok) {
        const etag = r.data?.etag ?? this.#base;
        // Another version of the file than this save's came after it.
        const seen = this.#disk;
        const after = seen && seen !== sentOn && seen.etag !== etag ? seen : null;
        this.#etag = this.#sent = null;
        this.#base = etag;
        this.#baseText = text;
        this.#disk = after ?? { etag, text, whole: true };
        this.#missed = after !== null;
        // What was typed while it saved goes in over the saved version.
        const unsaved = this.#doc !== text;
        this.#idle({ unsaved, conflict: null, failure: null });
        if (unsaved) this.change(this.#doc);
        return r;
      }
      // Code Foundry let go of it once more: the next save hands it in again.
      if (r.code === "changed") this.#sent = null;
      this.#idle({ failure: `Could not save: ${r.error}` });
      return r;
    });
  }

  #set(change: Partial<Shown>): void {
    this.#shown = { ...this.#shown, ...change };
    this.#marked();
    this.#tell();
  }

  /**
   * What was typed and Code Foundry does not hold is only here: the tab asks before it closes, and
   * keeps the page loaded (cf:view:unheld, a mark without the text). Before it asks, it has the
   * text handed in at once (handInNow), so that a close right after typing asks about held text.
   * The mark goes on with the keystroke itself, not a render later: a close the user asks for next
   * finds it.
   */
  #marked(): void {
    const on = !this.#ended && this.#shown.unsaved && (this.#shown.behind || this.#shown.unheld);
    if (on && !this.#mark) this.#mark = (client as UnheldClient).unheldText?.(this.handInNow) ?? null;
    else if (!on && this.#mark) {
      this.#mark();
      this.#mark = null;
    }
  }
}

/**
 * What the user types in the file of the view's own File tab, handed to Code Foundry as its own
 * editor does: held in memory only, so the tab's dot, the question before a close and the app's
 * own viewer have it, also when the view is gone. Give it what `useFile` has of the same file.
 * It starts on the text Code Foundry holds of the file, if any, else on the file; hands the text
 * in a moment after typing rests, and again after Code Foundry restarted; and saves, drops or
 * takes another tab's text when the user says so.
 */
export function useUnsavedText(target: FileTarget, file: FileState<FileText>, options: UnsavedTextOptions = {}): UnsavedTextState {
  const key = JSON.stringify([target.path, target.base ?? "", !!options.create]);
  const [edit, setEdit] = useState(() => ({ key, edit: new Edit(target, !!options.create) }));
  if (edit.key !== key) setEdit({ key, edit: new Edit(target, !!options.create) });
  const now = edit.edit;
  const shown = useSyncExternalStore(now.subscribe, now.get);
  useEffect(() => { now.file(file); }, [now, file]);
  useEffect(() => now.mount(), [now]);
  const code = useMemo<CodeEdit | null>(() => shown.editor ? { onChange: now.change, revision: shown.revision } : null, [now, shown.revision, shown.editor]);
  return useMemo(() => ({
    loading: shown.loading, text: shown.text, edit: code, unsaved: shown.unsaved, behind: shown.behind, conflict: shown.conflict, failure: shown.failure, busy: shown.busy,
    save: now.save, overwrite: now.overwrite, discard: now.discard, takeNewer: now.takeNewer, keepMine: now.keepMine,
  }), [shown, code, now]);
}
