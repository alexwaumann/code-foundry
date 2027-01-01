/** A question in the app's own dialog (dialog.show), for a page: the same options and result as a backend's pluginsdk.Ask. */
import { DialogError, type DialogErrorCode, type DialogResult } from "@/lib/dialogResult";
import { client } from "./client";
import type { CommandTypes, PageErrorCode } from "./operations";
import type { CallOptions } from "./view";

/** What a question shows: dialog.show's arguments. */
export type QuestionOptions = CommandTypes["dialog.show"][0];

/** What kept a question from the user, by the code of the call that failed: no answer of theirs. */
const failures: Partial<Record<PageErrorCode, DialogErrorCode>> = {
  "too-many": "busy",
  unavailable: "no-window",
  timeout: "hung",
  invalid: "invalid",
};

/**
 * Asks the user a question in the app's own dialog, from a click or a key press in the page:
 * resolved with the id of the button that they pressed, or cancelled with how they closed the
 * dialog, which is no error. A `signal` that aborts takes the question back: cancelled, `aborted`.
 *
 * It waits as long as the user takes, for a window and behind other dialogs, but a question from
 * the page while its own `Dialog` is on top opens over that dialog at once. What kept the question
 * from the user rejects with a DialogError, whose `code` says what: `busy` while another question
 * of the page's is open, `refused` without the user's click (or in a page that may not ask),
 * `no-window` when the window where it asked went, `invalid` for options it cannot show.
 *
 * A button grants nothing: an action run after it asks what it asks. Cancelled means no: the page
 * asks again only after the user's next click in it.
 */
export async function ask(options: QuestionOptions, opts: CallOptions = {}): Promise<DialogResult<{ button: string }>> {
  const r = await client.invoke("dialog.show", options, opts);
  if (!r.ok) {
    if (r.code === "cancelled") return { status: "cancelled", reason: "aborted" };
    throw new DialogError(failures[r.code] ?? "refused", r.error);
  }
  const answer = r.data;
  if (answer?.status === "resolved" && answer.data) return { status: "resolved", data: { button: answer.data.button } };
  if (answer?.status === "cancelled" && answer.reason) return { status: "cancelled", reason: answer.reason };
  throw new DialogError("invalid", "dialog.show answered with neither a button nor a reason");
}
