/**
 * The window and the transport: terminals, actions, layout, UI intents, events, health and the command service itself.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name:
 *
 *   export const terminalService: AreaService<typeof TerminalService> = (world) => ({ … });
 */
import type { AreaCommands } from "./area";

export const commands: AreaCommands = () => [];
