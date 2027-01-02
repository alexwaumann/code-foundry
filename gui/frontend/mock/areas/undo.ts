/**
 * The undo commands (internal/command/commands_undo.go): undo.list, the changes that the caller may
 * still take back, and undo.run, which takes one back. The records are mock/undos.ts.
 */
import { type CommandEntry, verb } from "../command";
import { CommandError } from "../errors";
import { undoPrincipal } from "../undoCaller";
import { noteUndo } from "../undoLines";
import type { World } from "../world";

/** formatUndos. */
function formatUndos(items: readonly { undoId: string; label: string; expiresAt?: string }[]): string {
  if (items.length === 0) return "nothing to undo";
  return items.map((u) => `${u.undoId}  ${u.label}${u.expiresAt ? ` (until ${new Date(u.expiresAt).toTimeString().slice(0, 5)})` : ""}`).join("\n");
}

export function commands(world: World): CommandEntry[] {
  return [
    verb("undo.list", {
      run: async (ctx) => {
        const principal = undoPrincipal(ctx);
        const list = { items: principal ? world.undos.items(principal) : [] };
        return Promise.resolve({ message: formatUndos(list.items), resultJson: JSON.stringify(list) });
      },
    }),
    verb("undo.run", {
      // It asks where a way back would: a workspace's never does here, where the daemon's asks
      // the window nothing either (a way back, and Undo.AskedUnlessToast).
      confirmIf: () => false,
      run: async (ctx, a) => {
        const id = (a.undo ?? "").trim();
        const u = world.undos.take(id, undoPrincipal(ctx));
        if (!u) throw new CommandError("notfound", `no undo ${id} that you may use (undo list has yours)`);
        const ran = await u.back();
        noteUndo(world, u.id, ran);
        // One without an expiry keeps a part that moved on: it may stand as the change left it again.
        const kept = u.stands ? ran.refused.filter((f) => f.code === "changed").map((f) => f.part) : [];
        if (kept.length > 0) world.undos.keep(u);
        const result = { undoId: u.id, ...ran, kept };
        const said = ran.refused.length === 0 ? `undid: ${u.label}`
          : ran.done.length === 0 ? `nothing put back of ${u.label}: ${ran.refused.map((f) => `${f.part}: ${f.error}`).join("; ")}`
          : `put back ${String(ran.done.length)} of ${String(ran.done.length + ran.refused.length)} of ${u.label}; left as it is: ${ran.refused.map((f) => `${f.part}: ${f.error}`).join("; ")}`;
        const message = kept.length > 0 ? `${said} (the undo keeps ${kept.join(", ")}: code-foundry undo run ${u.id} tries again)` : said;
        return { message, resultJson: JSON.stringify(result), ...(ran.refused.length > 0 && { exitCode: 1 }) };
      },
    }),
  ];
}
