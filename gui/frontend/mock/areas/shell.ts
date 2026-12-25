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
import { Code, ConnectError } from "@connectrpc/connect";
import { durationFromMs } from "@bufbuild/protobuf/wkt";
import type { EventService } from "../../src/gen/codefoundry/v1/events_pb";
import type { HealthService } from "../../src/gen/codefoundry/v1/health_pb";
import type { TerminalService } from "../../src/gen/codefoundry/v1/terminal_pb";
import type { UiService } from "../../src/gen/codefoundry/v1/ui_pb";
import { CommandError } from "../errors";
import { layoutRpcError } from "../layout";
import { daemonCommands } from "../daemonCommands";
import { terminalCommands } from "../terminalCommands";
import type { AreaCommands, AreaService } from "./area";

export const commands: AreaCommands = (world) => [...daemonCommands(world), ...terminalCommands(world)];

/** HealthService (internal/api/health.go): this daemon instance's pid, build and uptime. */
export const healthService: AreaService<typeof HealthService> = (world) => ({
  ping: () => ({ pid: world.pid, version: world.update.running, uptime: durationFromMs(Date.now() - world.startedAt) }),
});

/** EventService.SetClientState (internal/api/events_clients.go); Watch is mock/server.ts's (mock/eventStream.ts). */
export const eventService: AreaService<typeof EventService> = (world) => ({
  // Each part that is set, in the order of the fields, up to the first refused.
  setClientState: (req) => {
    const state = req.visible !== undefined || req.focused !== undefined;
    if (req.clientId === "" && (state || req.sidebarOrder)) throw new ConnectError("client_id is required", Code.InvalidArgument);
    if (state) {
      if (req.visible === undefined || req.focused === undefined) throw new ConnectError("visible and focused go together", Code.InvalidArgument);
      if (!world.clients.setState(req.clientId, { visible: req.visible, focused: req.focused })) throw new ConnectError("no open Watch stream has this client_id", Code.NotFound);
    }
    if (req.viewport) {
      try {
        world.layout.setViewport(req.clientId, req.viewport.width, req.viewport.height);
      } catch (err) {
        throw layoutRpcError(err);
      }
    }
    const o = req.sidebarOrder;
    if (o) {
      const r = { list: o.list, folded: o.folded, waiting: o.waiting, ember: o.ember, done: o.done, popup: o.popup, popupSeq: Number(o.popupSeq) };
      if (!world.sidebarOrders.publish(req.clientId, r)) throw new ConnectError("no open stream has this client id", Code.NotFound);
    }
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

/** TerminalService (internal/api/terminal.go over the terminal store); Attach is mock/server.ts's. */
export const terminalService: AreaService<typeof TerminalService> = (world) => ({
  write: (req) => rpc(() => (world.write(req.id, req.data), {})),
  resize: (req) =>
    rpc(() => {
      checkSize(req.cols, req.rows);
      world.resize(req.id, req.cols, req.rows);
      return {};
    }),
});
