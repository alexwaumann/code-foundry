/**
 * The plugin consent prompt (DECISIONS.md, "Consent"): plugin.enable, and plugin.install of a
 * folder that it enables, ask through the daemon's confirm (ConfirmationRequired, its message the
 * consent text) only when the user never agreed to add the plugin, or the folder replaces another one.
 * Their confirm opens the consent dialog (components/plugin/ConsentDialog) instead of the
 * generic one: registered here as their confirm presenter.
 */
import { create } from "zustand";
import type { PluginConsentView } from "@/api/command";
import { registerConfirmPresenter, registerOwnDialog, requestConfirm, type ConfirmRequest } from "./confirm";

export interface ConsentRequest {
  /** The daemon's consent text (plugin.ConsentText), shown whole when the parts did not come. */
  text: string;
  /** The text in parts, as the daemon sends them beside it. */
  consent?: PluginConsentView;
  caller?: string;
}

interface ConsentState {
  pending: (ConsentRequest & { resolve: (yes: boolean) => void }) | null;
}

export const useConsentStore = create<ConsentState>()(() => ({ pending: null }));

/** Opens the consent dialog; resolves true when the user enables. A second request cancels the first. */
export function requestConsent(req: ConsentRequest): Promise<boolean> {
  useConsentStore.getState().pending?.resolve(false);
  return new Promise((resolve) => {
    useConsentStore.setState({ pending: { ...req, resolve } });
  });
}

export function answerConsent(yes: boolean): void {
  const p = useConsentStore.getState().pending;
  if (!p) return;
  useConsentStore.setState({ pending: null });
  p.resolve(yes);
}

function present(req: ConfirmRequest): Promise<boolean> {
  return requestConsent({ text: req.message, ...(req.consent ? { consent: req.consent } : {}), ...(req.caller ? { caller: req.caller } : {}) });
}

registerConfirmPresenter("plugin.enable", present);
// plugin.install asks its consent of a folder that it enables or builds (the daemon's runsFolder),
// and of a registry's plugin in the generic dialog, with what it would install.
registerConfirmPresenter("plugin.install", (req) => (runsFolder(req.args) ? present(req) : requestConfirm(req)));

/** Whether a plugin.install call links and runs a folder, as the daemon tells them apart. */
function runsFolder(args: Readonly<Record<string, string>> | undefined): boolean {
  const ref = args?.ref ?? "";
  return (ref.startsWith("/") || ref.startsWith("~")) && (args?.enable === "true" || args?.watch !== undefined || args?.build !== undefined);
}
registerOwnDialog(useConsentStore, (s) => s.pending !== null);
