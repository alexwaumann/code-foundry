import { ConfigurePageCredential } from "../../bindings/github.com/alexwaumann/code-foundry/gui/daemonservice";
import { PluginService } from "@/gen/codefoundry/v1/plugin_pb";
import type { BackendResult } from "@/pagelib/view";
import { daemon } from "./endpoint";

// Never accept a page-supplied identity, value, edit revision or dialog text.
// The native editor reads its own metadata before opening the secure field.
export async function pageCredential(pageID: string, instance: string, binding: string, key: string, edit: boolean, signal: AbortSignal): Promise<BackendResult<{ saved: boolean }>> {
  signal.throwIfAborted();
  if (!edit) {
    const client = await daemon.client(PluginService);
    signal.throwIfAborted();
    const info = await client.pageCredential({ instance, binding, key }, { signal, timeoutMs: 15000 });
    return { ok: true, data: { saved: info.updatedAtMs !== 0n } };
  }
  const prompt = ConfigurePageCredential(pageID, instance, binding, key);
  const cancel = () => { void prompt.cancel(); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (!await prompt) return { ok: false, reason: "cancelled", error: "Credential entry cancelled" };
    return { ok: true, data: { saved: true } };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
