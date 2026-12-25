/**
 * The Mac's save dialog of file.write --save-as. The daemon names one window, the one in front,
 * in a ShowView that every window gets (internal/command ViewSaveAs): only the window whose events
 * stream it names shows the dialog, through its host, and tells the daemon where the user picked,
 * which then writes there. A browser has no such dialog, and says so: the daemon refuses the
 * call. What is written never comes here: the window has a name to suggest and a folder.
 */
import { appInfo, saveFile } from "@/api/app";
import { currentClientId } from "@/api/events";
import { runCommandForResult } from "./commands";

/** What file.write --save-as asks the window (ViewSaveAs's params). */
export interface SaveDialogAsk {
  id?: string;
  window?: string;
  folder?: string;
  name?: string;
}

/**
 * Shows the dialog that the daemon asked this window for, and answers it (file.picked). A
 * dialog for another window is left to that one. A late answer, after the daemon stopped
 * waiting, fails and says that nothing was written.
 */
export async function answerSaveDialog(ask: Readonly<SaveDialogAsk> | undefined): Promise<void> {
  const window = currentClientId();
  if (!ask?.id || !window || ask.window !== window) return;
  const dialog = ask.id;
  let answer: { answer: "picked"; path: string } | { answer: "cancelled" | "no-dialog" | "failed" };
  if (!(await appInfo())) {
    answer = { answer: "no-dialog" };
  } else {
    try {
      const picked = await saveFile(ask.folder ?? "", ask.name ?? "");
      answer = picked === null ? { answer: "cancelled" } : { answer: "picked", path: picked };
    } catch {
      answer = { answer: "failed" };
    }
  }
  // A place picked after the daemon stopped waiting was not written to, which the user hears of.
  await runCommandForResult("file.picked", { dialog, window, ...answer }, { quiet: true, expected: () => answer.answer !== "picked" });
}
