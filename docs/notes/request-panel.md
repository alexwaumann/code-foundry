# Permission and question requests

The [sketch](../sketches/needs-you/DESIGN.md) shows the interaction. The thread and the Needs you dialog render the same `RequestPanel`. A thread with several requests shows one above its composer. As requests arrive, `useRequestSteps` appends dots and keeps the current request selected. Resolved positions stay checked until the group ends. A very short shell pane still uses its one-line route to the dialog. The height threshold for a group stays the same as you switch requests.

The dialog measures its first loaded request and remembers the distance from the footer to the window bottom. The request grows up and scrolls inside its body. Recent messages use the space below the footer for the last four top-level conversation messages. Resizing the window recalculates the anchor. The dialog shares the thread watch and closes on the final confirmed removal. Other Needs you items, such as a woken snooze, still open the inline thread.

A hover card can approve a fully visible, single-line Bash command up to 120 characters. Compound commands, extra execution options, hidden characters, clipping and missing details require opening the dialog. Recheck the exact request on activation. The command and previous message are separate from the agent's reason. Auto may have no reason to show.

`thread.respond` applies the entire suggestions array. Describe every change and who receives it before confirming. Omit the session choice if any part is unreadable or targets persistent settings. One-time approval and denial stay available. History distinguishes `allow_session` from a one-time grant.

Shift+Tab from the editor focuses the request. Numbers act only there. Arrow keys move between open requests and text fields keep their editing keys. Escape backs out without sending. The thread store retains the question page, choices, custom text and optional denial reason in memory by thread and request ID. A failed response keeps that draft. A pending-list update retires it when the request leaves. The draft does not survive an app restart.

Vitest covers the request lifecycle and command payloads. WebKit covers keyboard focus, the hover handoff, zoom and the positions of the controls while switching requests and opening recent messages.
