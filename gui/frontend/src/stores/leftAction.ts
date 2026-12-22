import { notify } from "@/lib/notify";
import type { PageResult } from "@/pagelib/result";
import { commandSuccessNotice, showsItself, useCommandsStore } from "./commands";

/** Tells the user how an action ended that its page can no longer show, hidden or gone, as the app
 * does for its own. `caller` names the page, for an action that is no command of the app. */
export function tellEnd(command: string, caller: string, result: PageResult<unknown>) {
  const title = useCommandsStore.getState().commands.find(c => c.name === command)?.title;
  if (result.ok) {
    if (result.message && !showsItself(command)) notify({ level: "success", ...commandSuccessNotice(title ?? caller, result.message) });
  } else if (result.code !== "declined" && result.code !== "cancelled") {
    notify({ level: "error", title: title ? title + " failed" : "An action of " + caller + " failed", description: result.error });
  }
}
