import { randomUUID } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { verb } from "./command";
import { recalledChat } from "./emberRecall";
import { goJSON } from "./goJson";
import { confirmedIn } from "./invoke";
import type { World } from "./world";

function check(ctx: UiContext | undefined) {
  if (ctx?.activeView !== "settings") {
    throw new ConnectError("open Ember in Settings to do this", Code.PermissionDenied);
  }
}

function result(data: unknown) {
  return Promise.resolve({ message: "", resultJson: goJSON(data) });
}

/** Store.ReviewReset: what a reset would clear, and what is in its way. */
function inspectReset(world: World) {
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
    ...(threadId && { threadId }), enabled: ember.status().enabled, messages: rows.length, memories: ember.memory.length,
    requests: ember.requestHistory().requests.length, tasks: ember.list().length, timers: ember.timerList().length,
    followUps: ember.agenda.followUps.filter((f) => f.state === "scheduled").length,
    questions: ember.agenda.followUps.filter((f) => f.state === "needs").length,
    // The mock never ran an earlier version, so it has none of the chats that those kept.
    proposals: ember.agenda.proposals.length, earlierChats: 0, blockers,
  };
  const snapshot = goJSON([review, rows, ember.memory, ember.resetId, ember.agenda, ember.derived(), ember.timerList()]);
  return { review, snapshot, threadId };
}

export function resetCommands(world: World) {
  const ember = world.ember;
  const inspect = () => inspectReset(world);
  return [
    verb("ember.reset.prepare", {
      run(ctx) {
        check(ctx);
        const { review, snapshot } = inspect();
        const token = review.blockers.length ? "" : randomUUID();
        ember.review = { snapshot, token, expires: Date.now() + 300_000 };
        return result({ ...review, token });
      },
    }),
    verb("ember.reset.apply", {
      run(ctx, args) {
        check(ctx);
        const { review, snapshot, threadId } = inspect();
        if (!confirmedIn(ctx) || args.confirmation !== "RESET" || !ember.review?.token || args.token !== ember.review.token ||
          snapshot !== ember.review.snapshot || ember.review.expires <= Date.now() || review.blockers.length) {
          throw new ConnectError("Review the reset again", Code.FailedPrecondition);
        }
        const resetId = randomUUID();
        if (threadId) world.logs.resetResident(threadId);
        ember.reset(true, resetId);
        return result({ threadId, enabled: review.enabled, resetId });
      },
    }),
  ];
}
