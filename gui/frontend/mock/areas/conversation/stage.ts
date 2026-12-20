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

/** composerStageMost: how long the text may be, in characters, as the action has it. */
const STAGE_MOST = 16384;

export function stageCommands(world: World): CommandEntry[] {
  return [
    verb("composer.stage", {
      run: (ctx, a) => {
        const text = a.text ?? "";
        const id = a.thread ?? "";
        if (!trimSpace(text)) throw new CommandError("invalid", "is empty");
        // Go counts runes: code points, as Array.from does.
        const n = Array.from(text).length;
        if (n > STAGE_MOST) throw new CommandError("invalid", `is ${String(n)} characters, more than ${String(STAGE_MOST)}`);
        if (!id) throw new CommandError("invalid", "needs a thread: pass its id as thread (--thread in the CLI, or run it inside a thread)");
        world.thread(id);
        const windows = world.clients.windows();
        let staged = false;
        if (windows > 0 && world.logs.viewed(id)) {
          world.emit({ intent: { case: "stageComposer", value: { threadId: id, text } } });
          staged = true;
        }
        const message = ctx?.activeView ? "" : staged ? `windows=${String(windows)} thread=${id}` : `no app window shows thread ${id}: nothing was staged`;
        return plainResult(message, { staged, threadId: id });
      },
    }),
  ];
}
