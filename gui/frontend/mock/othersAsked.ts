import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { byUser } from "./invoke";

/**
 * othersAsked (internal/command/others_asked.go): the confirmIf of a command whose question goes
 * for the user's own call (the window's, or a CLI that no thread runs), which the app follows with
 * what happened and the way back. A page's, a plugin's or a thread's call is still asked, when
 * `when` says so.
 */
export function othersAsked(when?: (ctx: UiContext | undefined, args: Record<string, string>) => boolean): (ctx: UiContext | undefined, args: Record<string, string>) => boolean {
  return (ctx, args) => !byUser(ctx) && (when?.(ctx, args) ?? true);
}
