import { PageService } from "@/gen/codefoundry/v1/page_pb";
import { PluginService, type PageWatchValue as WireValue } from "@/gen/codefoundry/v1/plugin_pb";
import { daemon } from "./endpoint";
import type { ArtifactDocument } from "./page";
import { streamedFailure, type PageFailure } from "./pageFailure";
import { HEARTBEAT, type Heartbeat } from "./stream";

export interface PageWatch {
  id: number;
  resource: string;
  argsJson: string;
  /** The fields of the result that are wanted. Without any it is all of it. */
  select?: string[];
}

export interface PageWatchValue {
  id: number;
  result: { ok: true; data: unknown } | ({ ok: false } & PageFailure);
  /** The watch did not start, and has no other value. */
  refused: boolean;
}

/** The watches of one page that have another value, all of one revision together. The first message has none: from then on changePageWatches knows the session. */
export type PageWatchUpdate = PageWatchValue[] | Heartbeat;

function toUpdate({ values, heartbeat }: { values: WireValue[]; heartbeat?: unknown }): PageWatchUpdate {
  if (heartbeat) return HEARTBEAT;
  return values.map((v) => ({ id: Number(v.id), refused: v.refused, result: v.error ? streamedFailure(v) : { ok: true, data: JSON.parse(v.dataJson) as unknown } }));
}

export async function* watchFrontendResources(page: { instance: string; binding: string; version: number }, session: string, signal: AbortSignal): AsyncGenerator<PageWatchUpdate> {
  const client = await daemon.client(PluginService);
  for await (const msg of client.watchFrontendResources({ ...page, version: BigInt(page.version), session }, { signal })) yield toUpdate(msg);
}

export async function* watchArtifactResources(page: ArtifactDocument, session: string, signal: AbortSignal): AsyncGenerator<PageWatchUpdate> {
  const client = await daemon.client(PageService);
  for await (const msg of client.watchArtifactResources({ ...page, session }, { signal })) yield toUpdate(msg);
}

/** Ends watches and starts others, on the open stream of either kind of page. */
export async function changePageWatches(session: string, start: PageWatch[], end: number[], signal: AbortSignal): Promise<void> {
  const client = await daemon.client(PluginService);
  await client.changePageWatches({ session, start: start.map((w) => ({ ...w, id: BigInt(w.id) })), end: end.map(BigInt) }, { signal });
}
