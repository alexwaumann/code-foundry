/**
 * The conversation inside a thread: the stream, messages and steers, requests and answers, compaction, model and mode, attachments, waits, reports, asks, subscriptions, MCP, search and prompts.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name. The pieces live in mock/areas/conversation/.
 */
import type { AreaCommands } from "./area";
import { agentCommands } from "./conversation/agents";
import { mcpCommands } from "./conversation/mcp";
import { messageCommands } from "./conversation/messages";
import { editCommands } from "./conversation/edit";
import { metadataCommands } from "./conversation/metadata";
import { readCommands } from "./conversation/read";
import { stageCommands } from "./conversation/stage";
import { usageCommands } from "./conversation/usage";
import { subscriptionCommands, subscriptionIds } from "./conversation/subscriptions";
import { waitCommands } from "./conversation/wait";

export const commands: AreaCommands = (world) => {
  // Invoke resolves a subscription id's suffix against every thread's (resolve.go SubscriptionID).
  world.ids.listers.subscription ??= () => subscriptionIds(world);
  return [...messageCommands(world), ...editCommands(world), ...waitCommands(world), ...subscriptionCommands(world), ...stageCommands(world), ...agentCommands(world), ...mcpCommands(world), ...readCommands(world), ...metadataCommands(world), ...usageCommands(world)];
};

