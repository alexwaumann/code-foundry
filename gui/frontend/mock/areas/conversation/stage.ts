/**
 * composer.stage (internal/command/commands_composer_stage.go): text in a thread's composer,
 * not sent, through UiIntent.StageComposer, only when a window shows the thread (the
 * daemon's Viewed: a WatchThread stream on it). The CLI gets the message; the app JSON only.
 */
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import type { World } from "../../world";
import { plainResult } from "./rpc";
import { trimSpace } from "../../goStrings";

export function stageCommands(world: World): CommandEntry[] {
  return [
    verb("composer.stage", {
      run: (ctx, a) => {
        const text = a.text ?? "";
        const id = a.thread ?? "";
        if (!trimSpace(text)) throw new CommandError("invalid", "is empty");
        if (!id) throw new CommandError("invalid", "needs a thread (--thread, or run it inside a thread)");
        world.thread(id);
        const out = { windows: world.clients.windows(), receivers: 0, threadId: id, staged: false };
        if (out.windows > 0 && world.logs.viewed(id)) {
          out.receivers = world.emit({ intent: { case: "stageComposer", value: { threadId: id, text } } });
          out.staged = true;
        }
        const message = ctx?.activeView ? "" : out.staged ? `windows=${String(out.windows)} thread=${id}` : `no app window shows thread ${id}: nothing was staged`;
        return plainResult(message, out);
      },
    }),
  ];
}
