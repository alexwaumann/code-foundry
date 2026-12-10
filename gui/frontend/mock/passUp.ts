/**
 * A worker's question its lead passed up to the user (docs/notes/pass-up-question.md), for
 * the worker card's "passup" scenario (POST /__mock/workers?state=passup): s-wl-2 "Resize
 * across collapsed panes" asked its lead (`thread ask`), the lead ran `thread pass-up`, and
 * the question is the lead's ask in Needs you. The mock's thread.respond answers it as the
 * daemon does (MockThreadLogs.answerPassUp): the item on the lead resolves, the worker gets
 * the answer as the lead's message, and the lead gets a wake saying what the user answered.
 */
import { ThreadRequestState } from "../src/gen/codefoundry/v1/thread_pb";

/** The worker that asked (mock/workerCard.ts WORKERS[1]), and what. */
export const PASSUP_WORKER = { id: "s-wl-2", name: "Resize across collapsed panes" } as const;
export const PASSUP_QUESTION = "Should the body of a collapsed pane also drag, or only the gutters?";
export const PASSUP_ASSUMING = "only the gutters";
export const PASSUP_REQUEST = "pu-mock-resize";

/** The question item's input: an ask carries no options, so the user answers in Other. */
export const PASSUP_INPUT = JSON.stringify({ questions: [{ question: PASSUP_QUESTION, header: "", multiSelect: false, options: [] }] });

/** The question item on the lead, pending, as the daemon writes it (passup.go reservePassUp). */
export function passUpItem(): { case: "question"; value: { requestId: string; toolName: string; inputJson: string; state: ThreadRequestState; passedUp: { fromThreadId: string; fromName: string; threadAsk: boolean; assuming: string } } } {
  return {
    case: "question",
    value: { requestId: PASSUP_REQUEST, toolName: "AskUserQuestion", inputJson: PASSUP_INPUT, state: ThreadRequestState.PENDING,
      passedUp: { fromThreadId: PASSUP_WORKER.id, fromName: PASSUP_WORKER.name, threadAsk: true, assuming: PASSUP_ASSUMING } },
  };
}

/**
 * A worker's permission prompt the app passed up to its lead (docs/notes/pass-up-permission.md),
 * for the worker card's "passup-permission" scenario: s-wl-3 "Code block header" asks to run
 * `rm -rf dist`, the lead's answer was refused and its turn ended, so the app passed the prompt
 * up. The mock's thread.respond answers it as the daemon does (passup.go answerPassUp): the
 * worker's own prompt is answered, the item resolves, and the lead gets a wake saying what the
 * user chose.
 */
export const PASSUP_PERMISSION = {
  worker: { id: "s-wl-3", name: "Code block header" },
  request: "pu-mock-rm",
  workerRequest: "req-wl3-rm",
  command: "rm -rf dist",
} as const;

/** The pending line's summary and the lead's shown reason (items.go requestSummary). */
export const PASSUP_PERMISSION_SUMMARY = `From ${PASSUP_PERMISSION.worker.name}: Bash ${PASSUP_PERMISSION.command}`;

/** The permission item on the lead, pending, as the app writes it (passup_permission.go passedUpPermission). */
export function passUpPermissionItem(): { case: "permission"; value: { requestId: string; toolName: string; displayName: string; description: string; inputJson: string; suggestionsJson: string; state: ThreadRequestState; passedUp: { fromThreadId: string; fromName: string; byApp: boolean } } } {
  const p = PASSUP_PERMISSION;
  return {
    case: "permission",
    value: {
      requestId: p.request, toolName: "Bash", displayName: "Bash", description: p.command,
      inputJson: JSON.stringify({ command: p.command, description: "Remove the old build output" }),
      suggestionsJson: JSON.stringify([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm -rf dist" }], behavior: "allow", destination: "session" }]),
      state: ThreadRequestState.PENDING,
      passedUp: { fromThreadId: p.worker.id, fromName: p.worker.name, byApp: true },
    },
  };
}
