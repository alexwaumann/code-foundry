/**
 * The thread reads and the user's own, for a command that prints the read of its name as its
 * --json (internal/command/same_read.go). threadReads.ts and pageOwnReads.ts fill it as they
 * load; an area asks it at run time, so neither imports the other.
 */
import type { ChatAsker } from "./emberChatKept";
import type { PageRead } from "./pageReads";
import type { World } from "./world";

type Json = Record<string, unknown>;

const reads = new Map<string, (read: PageRead) => unknown>();

/** Adds the reads of a module (threadReads, pageOwnReads). */
export function registerReads(answers: Readonly<Record<string, (read: PageRead) => unknown>>): void {
  for (const [name, answer] of Object.entries(answers)) reads.set(name, answer);
}

/** What the read name gives with args, asked by thread (the caller's own, if any), as by may have it. */
export function readFor(world: World, name: string, args: Json, thread = "", by?: ChatAsker): Promise<unknown> {
  return Promise.resolve(readSync(world, name, args, thread, by));
}

/** readFor of a read that answers at once, as the user's own reads do. */
export function readSync(world: World, name: string, args: Json, thread = "", by?: ChatAsker): unknown {
  const answer = reads.get(name);
  if (!answer) throw new Error(`${name} is no read a command asks`);
  return answer({ world, args, path: "", view: "", thread, signal: new AbortController().signal, ...(by && { by }) });
}
