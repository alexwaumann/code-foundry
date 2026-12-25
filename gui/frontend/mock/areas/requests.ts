/**
 * The request commands (internal/command/commands_request.go): request.list, what threads asked
 * the app to do and the user has to allow first, and request.answer, the user's answer to one of
 * them. The queue itself is mock/requests.ts.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { type CommandEntry, verb } from "../command";
import { CommandError } from "../errors";
import { callerIsUser } from "../invoke";
import { NOT_USERS } from "../requests";
import { table } from "../tabwriter";
import type { World } from "../world";

interface Listed {
  id: string;
  state: string;
  threadId: string;
  summary: string;
  reason?: string;
}

/** formatUserRequests. */
function formatRequests(items: readonly Listed[]): string {
  if (items.length === 0) return "nothing waits for the user";
  const rows = [["ID", "STATE", "THREAD", "WHAT", "REASON"]];
  for (const q of items) rows.push([q.id, q.state, q.threadId, q.summary.split(/\s+/).filter(Boolean).join(" "), q.reason || "-"]);
  return table(rows);
}

export function commands(world: World): CommandEntry[] {
  // RegisterRequest's: every request that waits or runs.
  world.ids.listers.request ??= () => world.requests.list("").map((r) => r.id);
  return [
    verb("request.list", {
      run: async (_ctx, a) => {
        const list = (await world.operationResult("request.list", a.thread ? { thread: a.thread } : {})) as { items?: Listed[] };
        return { message: formatRequests(list.items ?? []), resultJson: JSON.stringify(list) };
      },
    }),
    verb("request.answer", {
      run: (ctx, a) => {
        if (!callerIsUser(ctx)) throw new ConnectError(NOT_USERS, Code.PermissionDenied);
        const decision = a.decision ?? "";
        const d = { allow: decision !== "deny", inThread: decision === "allow-in-thread", message: (a.message ?? "").trim() };
        if (d.allow && d.message) throw new CommandError("invalid", "a message goes with deny");
        const q = world.requests.answer(a.id ?? "", d);
        let message = `allowed ${q.id}: ${q.summary}; thread ${q.thread} is woken with the result`;
        if (!d.allow) message = `denied ${q.id}: ${q.summary}; thread ${q.thread} is told`;
        else if (q.state === "pending") message = `not done: what ${q.id} asks about has changed since you were asked, so it asks again: ${`${q.title} ${q.note}`.trim()}`;
        else if (d.inThread) message = `allowed ${q.id}, and the same for the rest of thread ${q.thread}: ${q.summary}`;
        return Promise.resolve({ message, resultJson: JSON.stringify(world.requests.record(q)) });
      },
    }),
  ];
}
