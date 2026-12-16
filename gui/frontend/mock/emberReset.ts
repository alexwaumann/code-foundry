import { randomUUID } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { verb } from "./command";
import { recalledChat } from "./emberRecall";
import { goJSON } from "./goJson";
import { confirmedIn, fromWindow } from "./invoke";
import type { World } from "./world";

function check(ctx: UiContext | undefined, settings = false) {
  if (!fromWindow(ctx) || (settings && ctx?.activeView !== "settings")) {
    throw new ConnectError("Open Ember in Code Foundry to do this", Code.PermissionDenied);
  }
}

function result(data: unknown) {
  return Promise.resolve({ message: "", resultJson: goJSON(data) });
}

/** Store.CountReset: what a reset would clear, and what is in its way. */
export function inspectReset(world: World) {
  const ember = world.ember;
  const threadId = ember.status().threadId ?? "";
  const rows = recalledChat(world, ember.requestHistory().messages, new Map()).map((e) => ({
    atMs: e.at.getTime(), user: e.kind !== "reply", text: e.text,
  }));
  const blockers = [];
  for (const id of new Set([threadId, ...ember.list().map((t) => t.threadId ?? "")])) {
    const t = world.threads.get(id);
    if (t && (t.status === ThreadStatus.BUSY || t.state === ThreadState.STARTING || world.logs.pendingOf(id).length)) {
      blockers.push({ threadId: id, title: t.name, detail: "Finish or stop this work before resetting Ember." });
    }
  }
  const review = {
    threadId, enabled: ember.status().enabled, messages: rows.length, memories: ember.memory.length,
    requests: ember.requestHistory().requests.length, tasks: ember.list().length, timers: ember.timerList().length,
    followUps: ember.agenda.followUps.filter((f) => f.state === "scheduled").length,
    questions: ember.agenda.followUps.filter((f) => f.state === "needs").length,
    proposals: ember.agenda.proposals.length, blockers,
  };
  const snapshot = goJSON([review, rows, ember.memory, ember.resetId, ember.agenda, ember.derived(), ember.timerList()]);
  return { review, snapshot, rows };
}

export function resetCommands(world: World) {
  const ember = world.ember;
  const inspect = () => inspectReset(world);
  return [
    verb("ember.reset.review", {
      run(ctx) {
        check(ctx, true);
        const { review, snapshot } = inspect();
        const token = review.blockers.length ? "" : randomUUID();
        ember.review = { snapshot, token, expires: Date.now() + 300_000 };
        return result({ ...review, token });
      },
    }),
    verb("ember.reset.apply", {
      run(ctx, args) {
        check(ctx, true);
        const { review, snapshot, rows } = inspect();
        if (!confirmedIn(ctx) || args.confirmation !== "RESET" || !ember.review?.token || args.token !== ember.review.token ||
          snapshot !== ember.review.snapshot || ember.review.expires <= Date.now() || review.blockers.length) {
          throw new ConnectError("Review the reset again", Code.FailedPrecondition);
        }
        const resetId = randomUUID();
        if (rows.length) ember.archives.unshift({ id: resetId, atMs: Date.now(), rows });
        if (review.threadId) world.logs.resetResident(review.threadId);
        ember.reset(true, resetId);
        return result({ threadId: review.threadId, enabled: review.enabled, resetId, archived: rows.length > 0 });
      },
    }),
    verb("ember.archive.list", {
      run(ctx) {
        check(ctx);
        return result(ember.archives.map(({ id, atMs, rows }) => ({ id, atMs, messages: rows.length })));
      },
    }),
    verb("ember.archive.read", {
      run(ctx, args) {
        check(ctx);
        const a = ember.archives.find((chat) => chat.id === args.id);
        const offset = Number(args.offset ?? 0);
        if (!a || offset < 0 || offset >= a.rows.length) throw new ConnectError("Invalid previous chat or offset", Code.InvalidArgument);
        return result({ messages: a.rows.slice(offset, offset + 50), nextOffset: offset + 50 < a.rows.length ? offset + 50 : null });
      },
    }),
  ];
}
