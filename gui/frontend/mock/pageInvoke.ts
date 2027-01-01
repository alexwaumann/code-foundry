/**
 * A page's one-shot read by its name, CommandService.Invoke with the page, its act and the answer
 * to its question (pageAct.ts), and its read ahead, PluginService.PrefetchResource with the page
 * (internal/api command.go invokePage, page_resources.go).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { PageRef } from "../src/gen/codefoundry/v1/data_pb";
import { create, equals } from "@bufbuild/protobuf";
import { pageOperations } from "../src/api/pageOperations";
import { type InvokeCommandRequest, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { artifactResource, authorized, refused, resolvedPage } from "./artifactResources";
import { isPluginCommand, withoutGesture } from "./pageCommand";
import { pageActs } from "./pageAct";
import { pageResource } from "./pageResources";
import type { World } from "./world";

interface Query { resource: string; argsJson: string; select?: string[]; prefetch?: boolean }

function readFor(world: World, ref: PageRef | undefined, query: Query, signal: AbortSignal): Promise<string> {
  const page = ref?.page;
  if (page?.case === "html") return artifactResource(world, { ...resolvedPage(page.value), ...query }, signal);
  if (page?.case === "plugin") return pageResource(world, world.plugins.pageCaller(page.value, query.resource, true, true), query, signal);
  throw new ConnectError("no page named", Code.InvalidArgument);
}

const acts = new WeakMap<World, ReturnType<typeof pageActs>>();

/** The pages' questions and their counts start afresh with /__mock/reset's new home. */
export function resetPageActs(world: World): void {
  acts.get(world)?.reset();
}

/** Invoke with a page: refused anything that is not the page's, as the daemon refuses it. */
export async function invokeForPage(world: World, req: InvokeCommandRequest, signal: AbortSignal) {
  const page = req.page?.page;
  try {
    return await pageCall(world, req, signal);
  } catch (err) {
    // A refusal for the page's trust says what its trust is now (internal/api command.go invokePage).
    throw page?.case === "html" ? world.pages.withAccess(resolvedPage(page.value).path, err) : err;
  }
}

/** Invoke with a page and the page origin in its context: a page's call names its page instead (internal/api command.go). */
export const pageOrigin = () => new ConnectError("a page's call names its page, and has no page origin", Code.InvalidArgument);

async function pageCall(world: World, req: InvokeCommandRequest, signal: AbortSignal) {
  const of = acts.get(world) ?? pageActs(world);
  acts.set(world, of);
  const args = Object.keys(req.args).length > 0;
  if (req.answer) {
    if (req.name || args || req.argsJson || req.select.length > 0 || req.context || req.confirmed || req.yes || req.ask || req.gesture || req.window || req.overPageDialog) {
      throw new ConnectError("an answer names the page and its question, and nothing else", Code.InvalidArgument);
    }
    if (!req.page) throw new ConnectError("no page named", Code.InvalidArgument);
    return of.answer(req.page, req.answer.requestId, req.answer.allow, req.settle, signal);
  }
  const read = () => readFor(world, req.page, { resource: req.name, argsJson: req.argsJson, select: req.select }, signal);
  if (req.gesture) {
    const c = req.context;
    if (args || req.select.length > 0 || req.confirmed || (c && !equals(UiContextSchema, c, create(UiContextSchema, { activeThreadId: c.activeThreadId })))) {
      throw new ConnectError("a page's act takes its arguments in args_json, and of a context only the thread it acts for", Code.InvalidArgument);
    }
    if (!req.page) throw new ConnectError("no page named", Code.InvalidArgument);
    if (req.overPageDialog && (req.name !== "dialog.show" || !req.window)) {
      throw new ConnectError("over_page_dialog is the window's word on a page's dialog.show, with the window that sends it", Code.InvalidArgument);
    }
    // A read with the gesture is the page's read: it takes nothing from the gesture.
    if (pageOperations.get(req.name)?.kind === "read") return { message: "", resultJson: await read() };
    return of.act(req.page, req, signal);
  }
  if (args || req.context || req.confirmed || req.yes || req.ask || req.settle || req.window || req.overPageDialog) {
    throw new ConnectError("a page's read takes its arguments in args_json and its context from its page, and settles nothing", Code.InvalidArgument);
  }
  // An HTML page's plugin command with no click runs nothing: refused after its trust (page_act.go withoutGesture).
  const page = req.page?.page;
  if (page?.case === "html" && isPluginCommand(req.name)) {
    if (!authorized(world, resolvedPage(page.value))) throw refused();
    throw withoutGesture(world, req.name);
  }
  return { message: "", resultJson: await read() };
}

/** Invoke with a page's arguments and no page. */
export function pageArgsWithoutPage(req: InvokeCommandRequest): void {
  if (req.argsJson !== "" || req.select.length > 0 || req.gesture || req.answer || req.settle || req.overPageDialog) {
    throw new ConnectError("args_json, select, gesture, answer, settle and over_page_dialog are a page's, which names its page", Code.InvalidArgument);
  }
}

/** PrefetchResource with a page: the page's own read ahead, in its own thread. */
export async function prefetchForPage(world: World, req: { resource: string; argsJson: string; threadId: string; page?: PageRef }, signal: AbortSignal): Promise<void> {
  if (req.threadId !== "") throw new ConnectError("a page reads ahead in its own thread", Code.InvalidArgument);
  await readFor(world, req.page, { resource: req.resource, argsJson: req.argsJson, prefetch: true }, signal);
}
