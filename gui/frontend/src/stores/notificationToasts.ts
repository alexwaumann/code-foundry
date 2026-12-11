/**
 * The arrival toast (docs/notes/notifications-3-bell.md): a notification that arrives while the
 * bell is shut shows as a toast through notify, with its level, its title, its body, its buttons
 * (each running notification.act) and, at the title line's end, the bell card's own Snooze and
 * Dismiss (components/notifications/NotificationCorner.tsx). Dismiss there is the card's: the
 * notification leaves the bell. Left alone, every toast closes after ARRIVAL_TOAST_MS, a
 * time-sensitive one too, and the notification stays in the bell; nothing on the toast only
 * closes it. The first ARRIVAL_TOAST_CAP arrivals of a burst toast one by one, the rest as one
 * "N more notifications" toast whose Open opens the bell (lib/notifications.ts). A toast whose
 * notification left the bell (acted on, dismissed, snoozed, withdrawn) goes with it, so no button
 * acts on a notification that is gone.
 */
import { createElement } from "react";
import type { NotificationEventView, NotificationView } from "@/api/notifications";
import { arrivalToasts, NO_BURST, shownNotifications, type ArrivalBurst } from "@/lib/notifications";
import { dismissNotice, notify, type Notice } from "@/lib/notify";
import { NotificationCorner } from "@/components/notifications/NotificationCorner";
import { actOnNotification } from "./notificationActions";
import { setBellOpen, useNotificationsStore } from "./notifications";

/** How long an arrival's toast stays: time to start acting on it (sonner pauses it while hovered). */
export const ARRIVAL_TOAST_MS = 5000;

/** The toast id of a notification's arrival: it arrives again in place. */
export function arrivalToastId(id: string): string {
  return `notification:${id}`;
}

export const MORE_TOAST_ID = "notification:more";

/**
 * The notice an arrival shows. `held` (its snooze menu is open) keeps it up: the pointer may
 * leave the toast for the menu, and sonner's timer would close both.
 */
export function arrivalNotice(n: NotificationView, held = false): Notice {
  return {
    id: arrivalToastId(n.id),
    level: n.level,
    title: n.title,
    description: n.body || undefined,
    buttons: n.actions.map((a, i) => ({
      label: a.label,
      onClick: () => {
        void actOnNotification(n.id, i, a.label);
      },
    })),
    corner: createElement(NotificationCorner, {
      id: n.id,
      inToast: true,
      onMenuOpenChange: (open: boolean) => {
        holdArrivalToast(n.id, open);
      },
      onAct: () => {
        lower(n.id);
      },
    }),
    duration: held ? Infinity : ARRIVAL_TOAST_MS,
    onClose: () => {
      raised.delete(n.id);
    },
  };
}

/** The notice for the arrivals past the cap. */
export function moreNotice(more: number): Notice {
  return {
    id: MORE_TOAST_ID,
    level: "info",
    title: `${String(more)} more notification${more === 1 ? "" : "s"}`,
    duration: ARRIVAL_TOAST_MS,
    action: {
      label: "Open",
      onClick: () => {
        setBellOpen(true);
      },
    },
  };
}

/** Arrival toasts up now, by notification id. */
const raised = new Map<string, NotificationView>();

/** Takes an arrival's toast down at once (its Dismiss or a snooze preset was pressed). */
function lower(id: string): void {
  if (!raised.delete(id)) return;
  dismissNotice(arrivalToastId(id));
}

/** Holds a toast up while its snooze menu is open, and gives it its time again once the menu shuts. Nothing for a toast that is down. */
export function holdArrivalToast(id: string, held: boolean): void {
  const n = raised.get(id);
  if (n) notify(arrivalNotice(n, held));
}
let burst: ArrivalBurst = NO_BURST;

/** The notification source's toasts (stores/events.ts), after the store took the event. */
export function raiseArrivalToasts(ev: NotificationEventView, nowMs = Date.now()): void {
  const shown = new Set(shownNotifications(ev.snapshot).map((n) => n.id));
  for (const id of [...raised.keys()]) {
    if (shown.has(id)) continue;
    raised.delete(id);
    dismissNotice(arrivalToastId(id));
  }
  const next = arrivalToasts(burst, ev, useNotificationsStore.getState().open, nowMs);
  burst = next.burst;
  const { each, more } = next;
  for (const n of each) {
    raised.set(n.id, n);
    notify(arrivalNotice(n));
  }
  if (more > 0) notify(moreNotice(more));
}

/** Test helper: forgets the toasts raised. */
export function resetArrivalToasts(): void {
  raised.clear();
  burst = NO_BURST;
}
