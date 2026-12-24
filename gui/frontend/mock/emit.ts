/**
 * command.EmitResult (internal/command/commands_ui.go): what a command that sends the app
 * windows an intent answers. World.emitTo sends the intent and returns one; a command's
 * run returns `.result()` (the ui.* commands, thread.open --focus: the message always) or
 * `.cliResult(ctx)` (the view.* commands: the message only to the CLI, since the GUI
 * toasts a non-empty one and there the change on screen is the feedback). Both carry the
 * JSON `{"windows":N,"receivers":M}`, as the resolved InvokeOut a command's run returns.
 */
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { InvokeOut } from "./gitops";

/** command.NoWindowMessage. */
export const NO_WINDOW_MESSAGE = "no app window is open: nothing was shown";

export class EmitResult {
  constructor(
    /** The app windows connected when the intent went out (GUI EventService streams). */
    readonly windows: number,
    /** The streams that received it: WatchIntents streams, the events hub's one subscription, plugins. Not a window count. */
    readonly receivers: number,
  ) {}

  /** Message: "windows=N", or NO_WINDOW_MESSAGE with none. */
  message(): string {
    return this.windows === 0 ? NO_WINDOW_MESSAGE : `windows=${String(this.windows)}`;
  }

  /** windows(): ends a message about a change the layout made ("no app window is open" with none). */
  windowsPhrase(): string {
    return this.windows === 0 ? "no app window is open" : `windows=${String(this.windows)}`;
  }

  /** The JSON result (encoding/json of EmitResult). */
  json(): string {
    return JSON.stringify({ windows: this.windows, receivers: this.receivers });
  }

  /** Result: the message and the JSON. */
  result(): Promise<InvokeOut> {
    return Promise.resolve({ message: this.message(), resultJson: this.json() });
  }

  /** CLIResult: the JSON, with the message only from the CLI (no active view). */
  cliResult(ctx: UiContext | undefined): Promise<InvokeOut> {
    if (ctx?.activeView) return Promise.resolve({ message: "", resultJson: this.json() });
    return this.result();
  }
}
