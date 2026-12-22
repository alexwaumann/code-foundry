import { ConfigureArtifactCredential, ConfigurePageCredential } from "../../bindings/github.com/alexwaumann/code-foundry/gui/daemonservice";
import { PageService } from "@/gen/codefoundry/v1/page_pb";
import type { ArtifactDocument } from "./page";
import { PluginService } from "@/gen/codefoundry/v1/plugin_pb";
import type { FetchAnswer } from "@/components/plugin/pageCalls";
import type { PageResult } from "@/pagelib/result";
import { daemon } from "./endpoint";
import { cancelled, declined, failed } from "./pageFailure";

// Never accept a page-supplied identity, value, edit revision or dialog text.
// The native editor reads its own metadata before opening the secure field.
export async function pageCredential(pageID: string, instance: string, binding: string, key: string, edit: boolean, signal: AbortSignal, origin = ""): Promise<PageResult<{ saved: boolean; origin?: string }>> {
  signal.throwIfAborted();
  if (!edit) {
    const client = await daemon.client(PluginService);
    signal.throwIfAborted();
    const info = await client.pageCredential({ instance, binding, key }, { signal, timeoutMs: 15000 });
    return { ok: true, data: { saved: info.updatedAtMs !== 0n, ...(info.serviceOrigin && { origin: info.serviceOrigin }) } };
  }
  return waitForEditor(ConfigurePageCredential(pageID, instance, binding, key, origin), signal);
}

export async function artifactCredential(pageID: string, doc: ArtifactDocument, key: string, edit: boolean, signal: AbortSignal, origin = ""): Promise<PageResult<{ saved: boolean; origin?: string }>> {
  signal.throwIfAborted();
  if (!edit) {
    const client = await daemon.client(PageService);
    signal.throwIfAborted();
    const info = await client.artifactCredential({ ...doc, key }, { signal, timeoutMs: 15000 });
    return { ok: true, data: { saved: info.saved, ...(info.serviceOrigin && { origin: info.serviceOrigin }) } };
  }
  return waitForEditor(ConfigureArtifactCredential(pageID, doc.path, doc.artifactId, doc.documentId, key, origin), signal);
}

type ServiceCaller = ArtifactDocument | { instance: string; binding: string };

export async function credentialFetch(caller: ServiceCaller, key: string, fetchUrl: string, signal: AbortSignal): Promise<PageResult<FetchAnswer>> {
  signal.throwIfAborted();
  const options = { signal, timeoutMs: 15000 };
  try {
    const result = "instance" in caller
      ? await (await daemon.client(PluginService)).pageCredential({ ...caller, key, fetchUrl }, options)
      : await (await daemon.client(PageService)).artifactCredential({ ...caller, key, fetchUrl }, options);
    if (result.httpStatus >= 200) {
      return { ok: true, data: { status: result.httpStatus, statusText: result.statusText, url: fetchUrl, headers: { ...result.headers }, body: result.body } };
    }
  } catch {
    signal.throwIfAborted();
  }
  return failed("failed", "Request failed. Check the connected service and token.");
}

// Only the shell's Page trust panel calls this. Page scripts have no delete operation.
export async function removeArtifactCredential(doc: ArtifactDocument, key: string, revision: string) {
  const client = await daemon.client(PageService);
  const { cleanupPending } = await client.artifactCredential({ ...doc, key, revision, remove: true }, { timeoutMs: 15000 });
  return cleanupPending;
}

async function waitForEditor(prompt: ReturnType<typeof ConfigurePageCredential>, signal: AbortSignal): Promise<PageResult<{ saved: boolean }>> {
  const cancel = () => { void prompt.cancel(); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (!await prompt) return signal.aborted ? cancelled : declined;
    return { ok: true, data: { saved: true } };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
