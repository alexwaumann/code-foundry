/**
 * A check of the arguments the frontend gives a built-in command, against the names the daemon
 * declares (commandArgs.ts, which `make mockgen` writes). TypeScript takes any key in a
 * Record<string, string>: an argument renamed in Go was still sent under its old name, which the
 * daemon refuses, and a unit test asserting the same object passed. A command that is not
 * built in (a plugin's), and arguments typed only as Record<string, string>, are not checked.
 */
import type { CommandArgNames } from "./commandArgs";

/**
 * A's keys that `name` does not take, each typed as a message: passing one is the error
 * "Type 'string' is not assignable to type '"split: no argument of tab.move, see src/api/commandArgs.ts"'".
 */
export type KnownArgs<N extends string, A> = N extends keyof CommandArgNames
  ? string extends keyof A
    ? unknown
    : { [K in Exclude<keyof A, CommandArgNames[N]>]: `${K & string}: no argument of ${N}, see src/api/commandArgs.ts` }
  : unknown;

/** A call of one command, its arguments as the daemon takes them. */
export interface CommandCall<N extends string = string> {
  name: N;
  args: Record<string, string>;
}

/** A call built here to run later, its arguments checked as runCommand checks them. */
export function commandCall<N extends string, A extends Record<string, string>>(name: N, args: A & KnownArgs<N, A>): CommandCall<N> {
  return { name, args };
}
