/**
 * What has to be done before the app restarts from inside it: Restart now in the update dialog
 * (stores/update.ts), and app.restart (with or without --window) or daemon.stop run from the palette, a key,
 * a menu or a notice (stores/commands.ts invokeConfirmed). Each hook bounds its own wait; a
 * failing one does not hold the restart. What keeps state across a restart registers one: the
 * composer drafts save after the attachments still being staged (shell/composerDrafts.ts).
 */

/** The commands that restart the window or the daemon, or stop the daemon. */
const RESTARTS: ReadonlySet<string> = new Set(["app.restart", "daemon.stop"]);

const hooks = new Set<() => Promise<void>>();

/** Adds a hook run before a restart; returns its removal. */
export function onBeforeRestart(hook: () => Promise<void>): () => void {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

/** Whether a command restarts the window or the daemon, or stops the daemon. */
export function isRestart(name: string): boolean {
  return RESTARTS.has(name);
}

/** Runs every hook and waits for all of them. */
export async function beforeRestart(): Promise<void> {
  await Promise.allSettled([...hooks].map((h) => h()));
}
