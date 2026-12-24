/**
 * Claude Code's own slash commands (api/slashCommands builtinSlashCommands), which a
 * composer offers after "/" while its thread has no list of its own: a thread Claude
 * never ran in, and the new-thread composer. One list for the app: the built-ins are the
 * same in every project. A composer loads it on mount; a reload keeps showing the previous
 * list (the same one stays the same array), and a failed one keeps what loaded before.
 */
import { create } from "zustand";
import { builtinSlashCommands, shareCommands, type SlashCommandView } from "@/api/slashCommands";

const NONE: readonly SlashCommandView[] = [];

interface BuiltinCommandsState {
  commands: readonly SlashCommandView[];
}

export const useBuiltinCommandsStore = create<BuiltinCommandsState>()(() => ({ commands: NONE }));

/** BuiltinSlashCommands, replaceable in tests. */
export type BuiltinCommandsFn = () => Promise<SlashCommandView[]>;

let inFlight: Promise<void> | null = null;

/** Loads (or reloads) the list. Concurrent loads share a request. */
export function loadBuiltinCommands(list: BuiltinCommandsFn = builtinSlashCommands): Promise<void> {
  if (inFlight) return inFlight;
  const run = (async () => {
    try {
      const next = await list();
      // An empty answer is a daemon that could not read them: keep what loaded before.
      if (next.length > 0) useBuiltinCommandsStore.setState((s) => ({ commands: shareCommands(s.commands, next) }));
    } catch {
      // A daemon without the call (v0.29.0), or one that is away: the composer offers the skills alone.
    } finally {
      inFlight = null;
    }
  })();
  inFlight = run;
  return run;
}

/** Claude Code's own slash commands (empty until loaded). */
export function useBuiltinCommands(): readonly SlashCommandView[] {
  return useBuiltinCommandsStore((s) => s.commands);
}

/** Test helper: forgets everything. */
export function resetBuiltinCommands(): void {
  inFlight = null;
  useBuiltinCommandsStore.setState({ commands: NONE });
}
