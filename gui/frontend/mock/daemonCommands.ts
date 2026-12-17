/**
 * The daemon.* commands (internal/command/commands_daemon.go, commands_capabilities.go):
 * this daemon instance's pid, build, uptime and home, and what the app can do.
 */
import { verb, type CommandEntry } from "./command";
import { HOME } from "./filesystem";
import type { World } from "./world";

/** The mock's version.Info. */
export const MOCK_BUILD = { version: "mock", commit: "", goVersion: "go1.26.0" };

/** version.SourceRepo. */
const SOURCE_REPO = "https://github.com/alexwaumann/code-foundry";

/** The config home and its socket (paths.Paths). */
const CONFIG_HOME = `${HOME}/.code-foundry`;
const SOCKET = `${CONFIG_HOME}/daemon.sock`;

/** version.Info.Source: a release tag's tree, else the commit's, else the repository. */
export function source(): { url: string; ref: string } {
  const commit = MOCK_BUILD.commit.replace(/-dirty$/, "");
  const tag = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(MOCK_BUILD.version);
  const tip = /^v\d+\.\d+\.\d+-tip\.\d+$/.test(MOCK_BUILD.version);
  let ref = "";
  if (tag && !tip) ref = MOCK_BUILD.version;
  else if (/^[0-9a-f]{7,40}$/.test(commit)) ref = commit;
  else if (tag) ref = MOCK_BUILD.version;
  return { url: ref ? `${SOURCE_REPO}/tree/${ref}` : SOURCE_REPO, ref };
}

/** time.Duration.String of whole seconds (the uptime rounded to a second). */
export function goSeconds(total: number): string {
  if (total === 0) return "0s";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${String(h)}h${String(m)}m${String(s)}s`;
  if (m > 0) return `${String(m)}m${String(s)}s`;
  return `${String(s)}s`;
}

/** The page read daemon.version (pageapi.DaemonVersion) but its welcome page: commit and sourceRef left out when empty. */
export function daemonVersionJson(): Record<string, string> {
  const src = source();
  return { version: MOCK_BUILD.version, ...(MOCK_BUILD.commit ? { commit: MOCK_BUILD.commit } : {}), goVersion: MOCK_BUILD.goVersion, sourceUrl: src.url, ...(src.ref ? { sourceRef: src.ref } : {}) };
}

export function daemonCommands(world: World): CommandEntry[] {
  return [
    verb("daemon.status", {
      run: () => {
        const up = Math.round((Date.now() - world.startedAt) / 1000);
        return Promise.resolve({
          message: `daemon pid ${String(world.pid)}, version ${MOCK_BUILD.version}, up ${goSeconds(up)}, home ${CONFIG_HOME}`,
          resultJson: JSON.stringify({
            pid: world.pid, version: MOCK_BUILD.version, ...(MOCK_BUILD.commit ? { commit: MOCK_BUILD.commit } : {}),
            startedAt: new Date(world.startedAt).toISOString(), uptimeSeconds: up, home: CONFIG_HOME, socket: SOCKET,
          }),
        });
      },
    }),
    verb("daemon.version", {
      run: async () => {
        const msg = `code-foundry ${MOCK_BUILD.version}${MOCK_BUILD.commit ? ` (${MOCK_BUILD.commit})` : ""}`;
        return { message: `${msg} ${MOCK_BUILD.goVersion}`, resultJson: JSON.stringify(await world.operationResult("daemon.version")) };
      },
    }),
  ];
}
