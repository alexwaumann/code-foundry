/**
 * Runs a linked-surface action (shell/linked.ts): a verb, quietly (the window shows what it did;
 * a failure is toasted), with a thread's context when it names one; the focus of an open tab,
 * with the keyboard following it into its pane; a terminal through PR 13's actions; or a note.
 */
import { notify } from "@/lib/notify";
import { runCommandForResult } from "@/stores/commands";
import { getUiContext } from "@/stores/context";
import { focusTabAndKeyboard } from "./commands";
import { newFreeTerminalTab, newTerminalTab, openTerminalIn } from "./terminalActions";
import type { LinkedAction } from "./linked";

export async function runLinked(a: LinkedAction): Promise<void> {
  if ("focus" in a) {
    await focusTabAndKeyboard(a.focus);
    return;
  }
  if ("say" in a) {
    notify({ level: "info", title: a.say });
    return;
  }
  if ("terminal" in a) {
    if (a.terminal === "show") await openTerminalIn(a.id, a.pane);
    else if (a.thread) await newTerminalTab({ thread: a.thread, pane: a.pane });
    else await newFreeTerminalTab(a.pane);
    return;
  }
  await runCommandForResult(a.run, a.args, { quiet: true, ...(a.thread ? { ctx: getUiContext({ kind: "thread", id: a.thread }) } : {}) });
}
