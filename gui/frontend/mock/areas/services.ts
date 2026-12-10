/**
 * Settings, themes, updates, notifications, memory, skills, agent search, dictation and Ember.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name.
 */
import type { NotificationService } from "../../src/gen/codefoundry/v1/notification_pb";
import type { UpdateService } from "../../src/gen/codefoundry/v1/update_pb";
import { verb } from "../command";
import { CommandError } from "../errors";
import { goJSON } from "../goJson";
import type { AreaCommands, AreaService } from "./area";
import { settingsCommands } from "./settingsCommands";

export const commands: AreaCommands = (world) => {
  // The notification id lister (RegisterNotification's SetIDLister): every one, closed too.
  world.ids.listers.notification ??= () => world.notifications.ids();
  return [
    ...settingsCommands(world),
    verb("notifications.test", {
      // soundVolume: the explicit volume (0–100), else the setting clamped, its default when it does not parse.
      run: (_ctx, a) => {
        let volume: number;
        if (a.volume !== undefined) {
          volume = Number(a.volume);
          if (volume < 0 || volume > 100) throw new CommandError("invalid", `volume ${String(volume)} is outside 0–100`);
        } else {
          const v = Number.parseInt(world.settings.value("notifications.sound_volume"), 10);
          volume = Number.isNaN(v) ? 50 : Math.min(Math.max(v, 0), 100);
        }
        const windows = world.emit({ intent: { case: "playAlertSound", value: { volume } } });
        const json = goJSON({ windows, receivers: windows });
        // The sound plays in a window: none open, none played.
        if (windows === 0) return Promise.resolve({ message: "no app window is open: no sound was played", resultJson: json });
        return Promise.resolve({ message: `alert sound at ${String(volume)}%: windows=${String(windows)}`, resultJson: json });
      },
    }),
  ];
};

export const notificationService: AreaService<typeof NotificationService> = (world) => ({
  list: (req) => world.notifications.listResponse(req.includeClosed),
});

export const updateService: AreaService<typeof UpdateService> = (world) => ({
  requestRestart: () => ({ delivered: world.update.requestRestart() }),
});
