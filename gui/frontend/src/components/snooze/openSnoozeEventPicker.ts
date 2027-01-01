/**
 * More events… (./SnoozeEventPicker.tsx) as the Until event menu opens it: the event picked is
 * snoozed until with thread.snooze (stores/snoozeEvents.ts).
 */
import { defineDialog, openDialog } from "@/lib/openDialog";
import { snoozeThreadUntilEvent } from "@/stores/snoozeEvents";
import { SnoozeEventPickerDialog } from "./SnoozeEventPicker";

/** The window's More events, for one thread at a time. */
export const SnoozeEventPicker = defineDialog(SnoozeEventPickerDialog);

/**
 * Opens More events for a thread (`inView`: its row is on screen, so no success toast). Deferred
 * two frames, as the move picker is, so the menu that picked it finishes closing and handing focus
 * back before the dialog's filter takes it (a menu's focus return landing after would leave the
 * filter without the keyboard).
 */
export function openSnoozeEventPicker(threadId: string, inView = true): void {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      openDialog(SnoozeEventPicker, { threadId }).then(
        (r) => {
          if (r.status === "resolved") void snoozeThreadUntilEvent(threadId, r.data, { inView });
        },
        () => undefined,
      );
    });
  });
}
