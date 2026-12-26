import { CommandService } from "@/gen/codefoundry/v1/command_pb";
import { PluginService } from "@/gen/codefoundry/v1/plugin_pb";
import { daemon } from "./endpoint";
import type { PageRefInit } from "./pageRef";

/**
 * A page's one-shot read of the operation called name, as that page reads it: CommandService.Invoke
 * with the page, which only the window's credential names. The value's JSON text; a refusal
 * throws with the page's words and code, as the read's always did.
 */
export async function readPage(
  page: PageRefInit, name: string, argsJson: string, select: readonly string[] | undefined,
  opts: { signal: AbortSignal; timeoutMs: number },
): Promise<string> {
  const c = await daemon.client(CommandService);
  const res = await c.invoke({ name, page, argsJson, select: select ? [...select] : [] }, opts);
  return res.resultJson;
}

/** Has the daemon read it for the page now and keep the answer for the page's next read or watch
 * of the same (PluginService.PrefetchResource with the page). The page hears nothing of it. */
export async function prefetchPage(page: PageRefInit, name: string, argsJson: string, signal: AbortSignal): Promise<void> {
  const c = await daemon.client(PluginService);
  await c.prefetchResource({ resource: name, argsJson, page }, { signal });
}
