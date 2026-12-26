import { PageService } from "@/gen/codefoundry/v1/page_pb";
import type { PageResult } from "@/pagelib/result";
import type { ArtifactDocument } from "./page";
import { daemon } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { htmlPageRef, pluginPageRef } from "./pageRef";
import { ANSWER_GRACE_MS, type ProxyFetchAnswer, type ProxyFetchCall } from "./proxyFetch";

/** The mounted document asking, as the shell knows it: a self-contained page or a plugin's. */
export type DocumentCaller = ArtifactDocument | { instance: string; binding: string };

/** The page SDK's fetch. The daemon makes the request, with cf.fetch's limits and refusals. */
export async function documentFetch(caller: DocumentCaller, { body, ...call }: ProxyFetchCall, signal: AbortSignal): Promise<PageResult<ProxyFetchAnswer>> {
  const request = { ...call, body: new TextEncoder().encode(body) };
  const options = { signal, timeoutMs: call.timeoutMs + ANSWER_GRACE_MS };
  try {
    const page = "instance" in caller ? pluginPageRef(caller) : htmlPageRef(caller);
    const res = await (await daemon.client(PageService)).fetch({ page, ...request }, options);
    return { ok: true, data: { status: res.status, statusText: res.statusText, headers: { ...res.headers }, body: new TextDecoder().decode(res.body), url: res.url } };
  } catch (err) {
    return pageFailure(err);
  }
}
