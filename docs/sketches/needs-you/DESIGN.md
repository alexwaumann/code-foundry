# Permissions and questions in Needs you

**Show one request at a time and keep the user's place.** Before this change, a thread stacked requests inside the composer. The dialog showed one beside the conversation and another composer. The hover card had separate controls, and its **Deny** action sent a denial immediately while the thread offered a reason field.

The [interactive sketch](./index.html) starts with four requests. Select the second dot for **Run tests**, open **Quick dialog**, and click the left arrow for **Long Bash**. Open **Recent messages** to see the conversation below the controls. Try writing a custom answer on the third request and returning to it after visiting the fourth. Each mode keeps its own sample state. Reset restores the selected example. No action runs a command or changes a real setting.

## Keep the controls still

Center the status dots between previous and next arrows at the bottom of the request, just above the composer. Keep the action row immediately above them. The dots replace the tab labels, pending count, and collapse control. A short command gives space back to the conversation, while a long one grows toward the top of the thread. When space runs out, scroll the body and offer **Show more** while content remains below.

Center the quick dialog on the first request each time it opens. Remember the position of its footer until it closes or the available window changes size. Switching requests, opening a denial, or inspecting a session grant moves only the top edge. **Recent messages** opens a separate area below the footer, extending only the bottom edge. This keeps the actions and navigation within reach throughout the interaction.

Use a larger amber dot for the current request, muted dots for other open requests, and a check for each completed one. Each dot has a clickable area, a name on hover, and an accessible label with the request's position and name. Keep completed positions until the final response so the targets stay put. Both arrow buttons and arrow keys skip completed requests. Disable the arrow at either end. A single request needs no navigation. Keep keyboard focus visible on controls and omit the colored strip along the side of the request, including after a mode change.

## Compare modes

The Mode picker belongs to the sketch. It changes the example, leaving the real thread settings alone. In the product, render requests the agent actually sends. Use the originating worker's mode and the supplied reason, even when the parent runs in a different mode.

| Example | What appears |
| --- | --- |
| Supervised | A long Bash pipeline, a short test command, a two-part question, and a project edit. The short command offers a session rule. The edit offers a change to the worker's mode. |
| Accept Edits | The project edit appears in history. Both commands still ask. The file request now concerns a shared file outside the project. |
| Auto | **Push branch** has a labeled example reason. **Long Bash** has no reason. The question still waits. |
| Unsupervised (concept only) | Routine work appears in history and the preference question remains. Code Foundry currently offers the three modes above. |

The [permission request](../../../internal/claudestream/types.go) can include an optional `decision_reason`. The [frontend](../../../gui/frontend/src/api/thread.ts) receives it as `decisionReason`. Display it when available and avoid repeating the generic mode description. If the agent supplies only a blocked path, identify that path. Otherwise show the mode and a neutral “Approval requested.” The command, mode, and previous message alone cannot establish why Auto asked.

## Where the request lives

| Location | Proposed behavior | Why |
| --- | --- | --- |
| Thread | Dock one request above the editor. Use the arrows to move through the queue or click a dot to jump directly to a request. | The editor stays available for a separate message, even when several workers are waiting. |
| Needs you hover | Quote the preceding message separately from the decision reason. Put **Go to thread** at the left of the action row as a secondary button. Offer **Allow once** for a short, fully visible command. **Deny…**, **Review full command**, **Review change**, and **Answer questions** open the dialog at that step. | Common approvals take one click. The originating thread is easy to reach without answering. |
| Quick dialog | Put **Recent messages** on the left, the same arrows and dots in the center, and a **Go to thread** button at the bottom right. On narrow screens, center the dots one row above the two buttons. After the last response succeeds, close and restore the previous focus and selection. | The decision stays in place while reading context. Moving to the thread keeps the selected request and draft. |

Use the same preview for the collapsed sidebar rail and the short-pane strip. Keep the strip's click target and ⌘⇧A as routes to the dialog. Apply the dock to writable embedded threads and Ember wherever they use the thread composer.

For the eight-line Bash example, hover shows the first three lines, the number of omitted lines, and **Review full command**. The thread and dialog present the complete command with literal line breaks, quoting, pipes, and continuations. Wrap long lines to keep the entire command readable. Page Up and Page Down scroll the request body when focused.

## What a decision means

- **Permission.** Lead with the specific action. Always show the actual command, path and diff, URL, or tool input. Keep the requesting worker and any exceptional reason visible. A description alone is insufficient for approval.
- **Allow once** acts immediately. Offer **Allow for session…** only when the request includes suggestions. Show every proposed rule or mode change, whose session it affects, and what else it permits before applying it. The extra click is intentional for a wider grant.
- **Deny…** opens the same optional explanation everywhere. Only **Send denial** or Enter in the reason field sends it.
- **Question.** Lead with the actual question. Use radio buttons for one answer and checkboxes for several. Reveal the text field on demand. Keep question progress separate from the list of requests. **Next question** saves locally. **Send answers** submits the set. Name the scope of Skip explicitly.

## Keyboard and pointer

Shift+Tab from the composer focuses the request. The dialog starts there. Left and right move between pending requests. The numbers are part of the clickable targets. A digit only acts inside the focused request. Typing in the composer, a custom answer, or a denial reason stays local to the field.

| Key | Permission | Question |
| --- | --- | --- |
| 1 | Allow once immediately | Pick or toggle option 1 |
| 2 | Review session scope if offered | Pick or toggle option 2 |
| 3 | Open the optional denial reason | Pick or toggle option 3, the custom answer in this example |
| Enter | Confirm the displayed session change or send a denial from its field | Advance or send the answers |
| Escape | Cancel the current step, dismiss the dialog, or return to the composer | Leave the custom field, dismiss the dialog, or return to the composer |

Keep 3 assigned to Deny even when 2 is unavailable. This avoids making a familiar key switch meaning between requests. Disable auto-repeat for decisions. Hover alone never takes keyboard focus or activates a shortcut.

## Cases to preserve in implementation

Reuse the existing request ordering and selection logic in `lib/needsAsk.ts`. Keep the visible request selected as new ones arrive. For a large queue, keep the arrows fixed and scroll the dots to keep the current one visible. Keep the action row visible while a long diff or answer list scrolls.

Share drafts in memory by thread and request ID across the dock and dialog. Keep the question page, picks, custom text, and denial reason through navigation or a failed send. Only the visible request can receive an action. Disable repeat submissions while sending. On failure, keep the draft and offer retry. If answered elsewhere, retire that request and announce the change. Never move a pending click to the next request.

Keep the hover read lightweight and check the exact request is still open. For missing, partial, clipped, or outdated data, offer review or navigation only. The dialog can continue to share the visible thread's watch. Use the existing `thread.respond` command. Keep one compact result in the timeline and leave unrelated Needs you items on their current path.
