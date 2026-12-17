/**
 * The thread reads, for a command that prints the read of its name as its --json
 * (internal/command/same_read.go). threadReads.ts fills it as it loads; an area asks it at run
 * time, so neither imports the other.
 */
import type { PageRead } from "./pageReads";
import type { World } from "./world";

type Json = Record<string, unknown>;

const reads = new Map<string, (read: PageRead) => unknown>();

/** Adds the reads of a module (threadReads). */
export function registerReads(answers: Readonly<Record<string, (read: PageRead) => unknown>>): void {
  for (const [name, answer] of Object.entries(answers)) reads.set(name, answer);
}

/** What the read name gives with args, asked by thread (the caller's own, if any). */
export function readFor(world: World, name: string, args: Json, thread = ""): Promise<unknown> {
  const answer = reads.get(name);
  if (!answer) throw new Error(`${name} is no read a command asks`);
  return Promise.resolve(answer({ world, args, path: "", view: "", thread, signal: new AbortController().signal }));
}
