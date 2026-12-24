/**
 * Settings, themes, updates, notifications, memory, skills, agent search, dictation and Ember.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name.
 */
import type { AreaCommands } from "./area";
import { settingsCommands } from "./settingsCommands";

export const commands: AreaCommands = (world) => {
  // The notification id lister (RegisterNotification's SetIDLister): every one, closed too.
  world.ids.listers.notification ??= () => world.notifications.ids();
  return [...settingsCommands(world)];
};
