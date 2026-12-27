import { proseOf } from "@/lib/prompt";

/** Milliseconds from the first key of a run until Ember comes down to watch, and without a key until it leaves. */
export const WARM = 900;
export const PAUSE = 4000;

/** What is written, without the files' chips and the spaces that come with them. */
const words = (text: string) => proseOf(text).replace(/\s+/g, "");

/**
 * Whether the user is writing, and in which composer. It is told of the user's own edits
 * and asked at any moment. It keeps no timer, so an edit costs two comparisons.
 */
export class Typing {
  private run: { id: string; from: number; last: number; on: boolean } | null = null;
  private text = "";

  /** The user changed the draft. Erasing all of it is stopping. */
  edit(id: string, text: string, now: number) {
    const before = this.text;
    this.text = text;
    if (text === "") this.run = null;
    else if (this.run?.id !== id || now - this.run.last > PAUSE) this.run = { id, from: now, last: now, on: false };
    else {
      this.run.last = now;
      // A file's chip put into the text is not writing.
      if (!this.run.on && now - this.run.from >= WARM) this.run.on = words(text) !== words(before);
    }
  }

  /** The draft was sent, or the user is gone. */
  over() {
    this.run = null;
    this.text = "";
  }

  /** The composer Ember should watch. */
  where(now: number): string | null {
    return this.run?.on && now - this.run.last <= PAUSE ? this.run.id : null;
  }

  /** Milliseconds since the last key. */
  quiet(now: number): number { return this.run ? now - this.run.last : Infinity; }
}
