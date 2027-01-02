/** Whose a call's undo is, and whether its answer's toast shows (internal/command/undo.go). */
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { afterClick, callerIsUser, callerThread, fromWindow } from "./invoke";
import { USER } from "./undos";

/** Context.principal: whose a call's undo is, "" for a caller that gets none. */
export function undoPrincipal(ctx: UiContext | undefined): string {
  const thread = callerThread(ctx);
  if (thread && !callerIsUser(ctx)) return `thread:${thread}`;
  if (fromWindow(ctx) || afterClick(ctx) || (ctx?.origin === CallOrigin.CLI && callerIsUser(ctx))) return USER;
  return "";
}

/** Context.ShowsToast: the window, or a page's act after the user's click in it. The window names
 * the thread it shows as its caller, so only a thread's own call (Context.Agent) is left out. */
export function showsToast(ctx: UiContext | undefined): boolean {
  const agent = callerThread(ctx) !== "" && !callerIsUser(ctx);
  return !agent && (fromWindow(ctx) || afterClick(ctx));
}
