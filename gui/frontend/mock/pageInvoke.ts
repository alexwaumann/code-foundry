/**
 * A page's one-shot read by its name, CommandService.Invoke with the page, and its read ahead,
 * PluginService.PrefetchResource with the page (internal/api command.go invokePage, page_resources.go).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { PageRef } from "../src/gen/codefoundry/v1/data_pb";
import type { InvokeCommandRequest } from "../src/gen/codefoundry/v1/command_pb";
import { artifactResource, resolvedPage } from "./artifactResources";
import { pageResource } from "./pageResources";
import type { World } from "./world";

interface Query { resource: string; argsJson: string; select?: string[]; prefetch?: boolean }

function readFor(world: World, ref: PageRef | undefined, query: Query, signal: AbortSignal): Promise<string> {
  const page = ref?.page;
  if (page?.case === "html") return artifactResource(world, { ...resolvedPage(page.value), ...query }, signal);
  if (page?.case === "plugin") return pageResource(world, world.plugins.pageCaller(page.value, query.resource, true, true), query, signal);
  throw new ConnectError("no page named", Code.InvalidArgument);
}

/** Invoke with a page: refused anything that is not the page's, as the daemon refuses it. */
export async function invokeForPage(world: World, req: InvokeCommandRequest, signal: AbortSignal) {
  if (Object.keys(req.args).length > 0 || req.context || req.confirmed || req.yes) {
    throw new ConnectError("a page's read takes its arguments in args_json and its context from its page", Code.InvalidArgument);
  }
  return { message: "", resultJson: await readFor(world, req.page, { resource: req.name, argsJson: req.argsJson, select: req.select }, signal) };
}

/** Invoke with a page's arguments and no page. */
export function pageArgsWithoutPage(req: InvokeCommandRequest): void {
  if (req.argsJson !== "" || req.select.length > 0) throw new ConnectError("args_json and select are a page's, which names its page", Code.InvalidArgument);
}

/** PrefetchResource with a page: the page's own read ahead, in its own thread. */
export async function prefetchForPage(world: World, req: { resource: string; argsJson: string; threadId: string; page?: PageRef }, signal: AbortSignal): Promise<void> {
  if (req.threadId !== "") throw new ConnectError("a page reads ahead in its own thread", Code.InvalidArgument);
  await readFor(world, req.page, { resource: req.resource, argsJson: req.argsJson, prefetch: true }, signal);
}
