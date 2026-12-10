/**
 * The real daemon's environment, as far as the mock reads it: what the daemon process was
 * started with (os.Getenv). The mock daemon has none of its own; POST /__mock/env sets it
 * (each key=value given, an empty value unsetting it) and POST /__mock/reset clears it.
 * Read by the editor resolution ($VISUAL, $EDITOR: mock/areas/projectGitOps.ts).
 */
const env = new Map<string, string>();

/** os.Getenv in the daemon: "" when unset. */
export function daemonGetenv(key: string): string {
  return env.get(key) ?? "";
}

/** POST /__mock/env: each key set to its value, or unset when the value is empty. */
export function setDaemonEnv(pairs: Iterable<[string, string]>): void {
  for (const [k, v] of pairs) {
    if (v === "") env.delete(k);
    else env.set(k, v);
  }
}

export function resetDaemonEnv(): void {
  env.clear();
}
