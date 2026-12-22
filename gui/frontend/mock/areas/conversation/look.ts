/**
 * thread.look (internal/command/commands_thread_look.go): one warning, time-sensitive bell
 * request per thread under the key look:<thread>, skipped while the thread is on screen in the
 * window's space; --requested=false takes back an active one.
 */
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import { notificationErr } from "../../notifications";
import type { World } from "../../world";
import { plainResult } from "./rpc";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);

export function lookCommands(world: World): CommandEntry[] {
  const notes = world.notifications;
  return [
    verb("thread.look", {
      when: hasThread,
      run: (_ctx, a) => {
        notes.calls.push(`thread.look ${JSON.stringify(a)}`);
        const id = a.id ?? "";
        const key = `look:${id}`;
        if (a.requested === "false") {
          if (a.title || a.body) throw new CommandError("invalid", "false takes no title or body");
          if (!notes.activeByKey(key)) return plainResult(`thread ${id} was not asking the user to look`, { posted: false });
          const n = notes.withdraw(key);
          return plainResult(`withdrew thread ${id}'s request to look (${n.id})`, { posted: false, withdrawn: true, notification: notes.view(n) });
        }
        if (!a.title) throw new CommandError("invalid", "say what the user should look at");
        if (notes.threadOnScreen(id)) {
          return plainResult(`not needed: thread ${id} is on screen in the space the user's window shows; nothing was posted`, { posted: false, reason: "on-screen" });
        }
        let res;
        try {
          res = notes.postResult({ key, level: "warning", timeSensitive: true, title: a.title, body: a.body ?? "", threadId: id });
        } catch (err) {
          throw notificationErr(err, "title");
        }
        const { note: n, outcome } = res;
        let message = `asked the user to look: the bell and this thread's row show it until they open the thread (${n.id})`;
        if (outcome === "updated") message = `updated the request to look in place (${n.id})`;
        else if (outcome === "unchanged" && n.state === "active") message = `already asking the user to look with these words (${n.id})`;
        else if (outcome === "unchanged") message = `the user ${n.state} this request already (${n.id}); new words ask again`;
        return plainResult(message, { posted: true, outcome, notification: notes.view(n) });
      },
    }),
  ];
}
