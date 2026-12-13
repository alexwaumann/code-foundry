/**
 * The conversation inside a thread: the stream, messages and steers, requests and answers, compaction, model and mode, attachments, waits, reports, asks, subscriptions, MCP, search and prompts.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name. The pieces live in mock/areas/conversation/.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { ThreadService } from "../../src/gen/codefoundry/v1/thread_pb";
import { oneLine } from "../thread";
import { readThemeFile } from "../themeFile";
import { protoThemeText } from "../userThemes";
import type { World } from "../world";
import type { AreaCommands, AreaService } from "./area";
import { agentCommands } from "./conversation/agents";
import { lookCommands } from "./conversation/look";
import { mcpCommands, mcpReconnect, mcpStatusStarted } from "./conversation/mcp";
import { messageCommands, messageRpcs } from "./conversation/messages";
import { metadataCommands, metadataRpcs } from "./conversation/metadata";
import { readCommands } from "./conversation/read";
import { rpc, rpcAsync } from "./conversation/rpc";
import { stageCommands } from "./conversation/stage";
import { usageCommands } from "./conversation/usage";
import { listSubscriptions, subscriptionCommands, subscriptionIds, subscriptionRpcs } from "./conversation/subscriptions";
import { waitCommands, waitRpc } from "./conversation/wait";
import { trimSpace } from "../goStrings";

export const commands: AreaCommands = (world) => {
  // Invoke resolves a subscription id's suffix against every thread's (resolve.go SubscriptionID).
  world.ids.listers.subscription ??= () => subscriptionIds(world);
  return [...messageCommands(world), ...waitCommands(world), ...subscriptionCommands(world), ...lookCommands(world), ...stageCommands(world), ...agentCommands(world), ...mcpCommands(world), ...readCommands(world), ...metadataCommands(world), ...usageCommands(world)];
};

/** What is at abs on the mock's disk: a file, a folder, or nothing. */
function fileAt(world: World, abs: string): "file" | "dir" | undefined {
  const disk = world.files;
  if (!disk) return undefined;
  if (disk.textOf(abs) !== null) return "file";
  return disk.hasFolder(abs) ? "dir" : undefined;
}

export const threadService: AreaService<typeof ThreadService> = (world) => {
  const m = messageRpcs(world);
  const subs = subscriptionRpcs(world);
  const md = metadataRpcs(world);
  return {
    subscribe: (req) => rpc(() => subs.subscribe(req)),
    unsubscribe: (req) => rpc(() => subs.unsubscribe(req)),
    listSubscriptions: (req) => rpc(() => ({ subscriptions: listSubscriptions(world, req.subscriberThreadId) })),
    stopWaiting: (req) => rpc(() => subs.stopWaiting(req)),
    send: (req) => rpc(() => m.send(req)),
    compact: (req) => rpc(() => m.compact(req)),
    interrupt: (req) => rpcAsync(() => m.interrupt(req)),
    respond: (req) => rpc(() => m.respond(req)),
    cancelMessage: (req) => rpc(() => m.cancelMessage(req)),
    resendMessage: (req) => rpc(() => m.resendMessage(req)),
    setModel: (req) => rpcAsync(() => m.setModel(req)),
    setPermissionMode: (req) => rpcAsync(() => m.setPermissionMode(req)),
    setEffort: (req) => rpc(() => m.setEffort(req)),
    wait: (req, ctx) =>
      rpcAsync(() => {
        const t = req.timeout;
        const timeoutMs = t ? Number(t.seconds) * 1000 + Math.floor(t.nanos / 1e6) : 0;
        return waitRpc(world, { id: req.id, until: req.until, timeoutMs, after: req.after, byThreadId: req.byThreadId }, ctx.signal);
      }),
    // code-foundry view.inline's RPC (internal/store/thread html.go).
    showHtml: (req) =>
      rpc(() => {
        const r = world.logs.showHtml(req.threadId, req.path, req.title, { again: req.again, panel: req.panel, markup: req.markup, icon: req.icon, description: req.description, thumbnail: req.thumbnail }, (abs) => fileAt(world, abs));
        // The thread owns the page now: a new owner is announced, as the daemon's Record does.
        world.pages.shown(req.path, req.threadId);
        return { item: r.item, reused: r.reused, earlierItemId: r.earlier };
      }),
    // code-foundry theme save from the thread (internal/store/thread theme.go).
    showTheme: (req) =>
      rpc(() => {
        // ShowTheme parses the whole file before it looks for the thread.
        const problem = readThemeFile(protoThemeText(req.theme?.theme)).problem;
        if (problem) throw new ConnectError(`invalid argument: invalid theme: ${problem}`, Code.InvalidArgument);
        world.thread(req.threadId);
        return { item: world.logs.showTheme(req.threadId, req.theme ?? {}) };
      }),
    // AddNote (internal/store/thread note.go): one line, at most 500 characters.
    addNote: (req) =>
      rpc(() => {
        const text = trimSpace(oneLine(req.text, 500));
        if (text === "") throw new ConnectError("invalid argument: a note needs text", Code.InvalidArgument);
        world.thread(req.threadId);
        return { item: world.logs.note(req.threadId, { text }) };
      }),
    // Reports, budgets, asks and pass-ups (internal/store/thread metadata.go, ask.go, passup.go).
    report: (req) => rpc(() => md.report(req)),
    ask: (req) => rpc(() => md.ask(req)),
    setBudget: (req) => rpc(() => md.setBudget(req)),
    passUp: (req) => rpc(() => md.passUp(req)),
    // A thread's MCP servers (internal/store/thread mcp.go).
    mcpStatus: (req) => rpcAsync(async () => ({ status: await mcpStatusStarted(world, req.threadId, req.refresh) })),
    mcpReconnect: (req) => rpcAsync(() => mcpReconnect(world, req.threadId, req.serverName)),
  };
};
