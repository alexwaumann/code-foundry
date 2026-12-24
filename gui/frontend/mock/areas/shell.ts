/**
 * The window and the transport: terminals, actions, layout, UI intents, events, health and the command service itself.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name:
 *
 *   export const terminalService: AreaService<typeof TerminalService> = (world) => ({ … });
 *
 * The bigger pieces live beside it: the daemon.* commands (mock/daemonCommands.ts), the
 * terminal verbs (mock/terminalCommands.ts), and the action verbs (mock/actions.ts).
 */
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { Code, ConnectError } from "@connectrpc/connect";
import { durationFromMs } from "@bufbuild/protobuf/wkt";
import type { EventService } from "../../src/gen/codefoundry/v1/events_pb";
import type { HealthService } from "../../src/gen/codefoundry/v1/health_pb";
import type { ActionService } from "../../src/gen/codefoundry/v1/action_pb";
import type { TerminalService } from "../../src/gen/codefoundry/v1/terminal_pb";
import type { UiService } from "../../src/gen/codefoundry/v1/ui_pb";
import { CommandError } from "../errors";
import { goQuote } from "../invoke";
import { HOME } from "../filesystem";
import { WELCOME_PAGE } from "../pages";
import { daemonCommands, MOCK_BUILD } from "../daemonCommands";
import { folderOnDisk, terminalCommands } from "../terminalCommands";
import { capabilitiesCommand } from "../capabilities";
import type { AreaCommands, AreaService } from "./area";

export const commands: AreaCommands = (world) => [...daemonCommands(world), capabilitiesCommand(world), ...terminalCommands(world)];

/** HealthService (internal/api/health.go): this daemon instance's pid, build and uptime. */
export const healthService: AreaService<typeof HealthService> = (world) => ({
  ping: () => ({ pid: world.pid, version: world.update.running, uptime: durationFromMs(Date.now() - world.startedAt) }),
  version: () => ({ version: MOCK_BUILD.version, commit: MOCK_BUILD.commit, goVersion: MOCK_BUILD.goVersion, welcomePage: WELCOME_PAGE }),
});

/** EventService.SetClientState (internal/api/events_clients.go); Watch is mock/server.ts's (mock/eventStream.ts). */
export const eventService: AreaService<typeof EventService> = (world) => ({
  setClientState: (req) => {
    if (req.clientId === "") throw new ConnectError("client_id is required", Code.InvalidArgument);
    if (!world.clients.setState(req.clientId, { visible: req.visible, focused: req.focused })) throw new ConnectError("no open Watch stream has this client_id", Code.NotFound);
    return {};
  },
});

/** UiService's shot RPCs (internal/api/ui.go WatchShots, PublishShot) over the world's broker (mock/shots.ts); the rest is mock/server.ts's. */
export const uiService: AreaService<typeof UiService> = (world) => ({
  watchShots: (_req, ctx) => world.shots.watch(ctx.signal),
  publishShot: (req) => {
    world.shots.publish(req);
    return {};
  },
});

/** A mock failure with the Connect code the daemon's handlers give it (terminalError, actionError). */
function rpc<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CommandError) throw new ConnectError(err.message, { unavailable: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound }[err.kind]);
    throw err;
  }
}

/** size: a size beyond what the wire's uint16 holds. */
function checkSize(cols: number, rows: number): void {
  if (cols > 0xffff || rows > 0xffff) throw new ConnectError(`size ${String(cols)}x${String(rows)} out of range`, Code.InvalidArgument);
}

/**
 * lookPath (internal/store/terminal env.go): a program name without a slash must be an
 * executable file in a PATH directory; the host's PATH stands in for the login shell's.
 */
function lookPath(name: string): void {
  if (name.includes("/")) return;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try {
      const st = statSync(join(dir || ".", name));
      if (st.isFile() && (st.mode & 0o111) !== 0) return;
    } catch {
      // not here
    }
  }
  throw new CommandError("invalid", `invalid terminal spec: ${goQuote(name)} not found in PATH`);
}

/** The terminal store's largest size in either dimension (maxDimension). */
const MAX_DIMENSION = 4096;

/** TerminalService (internal/api/terminal.go over the terminal store); Attach is mock/server.ts's. */
export const terminalService: AreaService<typeof TerminalService> = (world) => ({
  list: () => ({ terminals: world.terminalList() }),
  get: (req) => rpc(() => ({ terminal: world.terminalMsg(world.term(req.id)) })),
  create: (req) =>
    rpc(() => {
      checkSize(req.cols, req.rows);
      if (req.argv.length === 0 || req.argv[0] === "") throw new CommandError("invalid", "invalid terminal spec: empty argv");
      const cols = req.cols || 80;
      const rows = req.rows || 24;
      if (cols > MAX_DIMENSION || rows > MAX_DIMENSION) throw new CommandError("invalid", `invalid terminal spec: size ${String(cols)}x${String(rows)}`);
      // prepare: the cwd (home when unset) must be a folder, before the program is looked up.
      const cwd = req.cwd || HOME;
      if (!folderOnDisk(world, cwd)) throw new CommandError("invalid", `invalid terminal spec: cwd ${goQuote(cwd)} is not a directory`);
      lookPath(req.argv[0] ?? "");
      const t = world.create(req.argv, cwd, req.labels, "shell", { cols, rows });
      return { terminal: world.terminalMsg(t) };
    }),
  write: (req) => rpc(() => (world.write(req.id, req.data), {})),
  resize: (req) =>
    rpc(() => {
      checkSize(req.cols, req.rows);
      world.resize(req.id, req.cols, req.rows);
      return {};
    }),
  kill: (req) =>
    rpc(() => {
      void world.hangup(req.id);
      return {};
    }),
  remove: (req) => rpc(() => (world.remove(req.id), {})),
  close: async (req) => {
    try {
      await world.close(req.id);
    } catch (err) {
      rpc(() => {
        throw err;
      });
    }
    return {};
  },
});

/** ActionService.StopRun (internal/api/action.go); the rest is mock/server.ts's. */
export const actionService: AreaService<typeof ActionService> = (world) => ({
  stopRun: (req) => rpc(() => ({ run: world.actions.stopRun(req.runId) })),
});
