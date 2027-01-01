/**
 * The plugin consent prompt (DECISIONS.md, "Consent"): plugin.enable, and plugin.install of a
 * folder that it enables, ask through the daemon's confirm (ConfirmationRequired, its message the
 * consent text) only when the user never agreed to add the plugin, or the folder replaces another one.
 * Their confirm opens the consent dialog (./ConsentDialog.tsx) instead of the generic one:
 * registered here as their confirm presenter.
 */
import { defineDialog, openDialog, openedDialogs } from "@/lib/openDialog";
import { DialogError } from "@/lib/dialogResult";
import { registerConfirmPresenter, requestConfirm, type ConfirmRequest } from "@/stores/confirm";
import { ConsentDialog, type ConsentProps } from "./ConsentDialog";

/** The window's consent prompt, for one plugin at a time. */
export const PluginConsent = defineDialog(ConsentDialog);

const consentShows = () => openedDialogs.getState().some((e) => e.open && e.definition === (PluginConsent as unknown));

/** Resolves once no consent shows. */
function consentClosed(): Promise<void> {
  return new Promise((resolve) => {
    if (!consentShows()) {
      resolve();
      return;
    }
    const stop = openedDialogs.subscribe(() => {
      if (consentShows()) return;
      stop();
      resolve();
    });
  });
}

/**
 * Opens the consent dialog; true when the user enables. One asked while another shows (a second
 * switch pressed before the first's question came, a page's or a thread's enable) waits for it and
 * shows next, guarded: it comes up where the user's presses on the one before land.
 */
async function present(req: ConfirmRequest): Promise<boolean> {
  const props: ConsentProps = { text: req.message, ...(req.consent && { consent: req.consent }), ...(req.caller && { caller: req.caller }) };
  for (let queued = false; ; queued = true) {
    try {
      const r = await openDialog(PluginConsent, queued ? { ...props, queued } : props);
      return r.status === "resolved";
    } catch (err) {
      if (!(err instanceof DialogError) || err.code !== "busy") return false;
      await consentClosed();
    }
  }
}

/** Whether a plugin.install call links and runs a folder, as the daemon tells them apart. */
function runsFolder(args: Readonly<Record<string, string>> | undefined): boolean {
  const ref = args?.ref ?? "";
  return (ref.startsWith("/") || ref.startsWith("~")) && (args?.enable === "true" || args?.watch !== undefined || args?.build !== undefined);
}

registerConfirmPresenter("plugin.enable", present);
// plugin.install asks its consent of a folder that it enables or builds (the daemon's runsFolder),
// and of a registry's plugin in the generic dialog, with what it would install.
registerConfirmPresenter("plugin.install", (req) => (runsFolder(req.args) ? present(req) : requestConfirm(req)));
