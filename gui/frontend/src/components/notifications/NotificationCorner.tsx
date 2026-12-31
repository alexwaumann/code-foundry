import { useState, type ReactElement } from "react";
import { AlarmClock, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import { snoozePresets } from "@/lib/snooze";
import { dismissNotification, snoozeNotification } from "@/stores/notificationActions";

const CORNER = "size-5 text-cf-text-muted hover:text-cf-text aria-expanded:text-cf-text";

/**
 * The snooze presets (lib/snooze.ts snoozePresets, the thread snooze's own four, each with its
 * time), computed when the menu opens. A notification has no "Save for later" (it needs a time
 * to come back) and no date dialog: those are the thread's.
 */
function SnoozeItems({ id, onAct }: { id: string; onAct?: () => void }) {
  const [now] = useState(() => Date.now());
  return snoozePresets(now).map((p) => (
    <DropdownMenuItem
      key={p.id}
      data-testid="notification-snooze-preset"
      data-preset={p.id}
      onSelect={() => {
        onAct?.();
        void snoozeNotification(id, p.untilMs);
      }}
    >
      {p.label}
      <span className="ml-auto pl-6 text-caption tabular-nums">{p.hint}</span>
    </DropdownMenuItem>
  ));
}

export interface NotificationCornerProps {
  id: string;
  /**
   * On an arrival toast (stores/notificationToasts.ts): no tooltips, the menu opens upward and
   * over the Toaster, and its pointer events stay out of the toast's swipe handling (a portal's
   * events bubble through the React tree). Its focus moves stay out of the Toaster too: sonner
   * hands the keyboard back to what had it before when the keyboard leaves the toast's own
   * elements, which the menu's are not, so a move between its items closed it.
   */
  inToast?: boolean;
  /** The snooze menu opened or shut. */
  onMenuOpenChange?: (open: boolean) => void;
  /** Dismiss or a snooze preset was pressed, before its command runs. */
  onAct?: () => void;
}

/**
 * The host's two corner buttons on a notification, the same pair wherever one shows (the bell's
 * card, a thread row's hover card, an arrival toast): Snooze (its presets) and Dismiss. Never a
 * plugin's.
 */
export function NotificationCorner({ id, inToast = false, onMenuOpenChange, onAct }: NotificationCornerProps) {
  const named = (label: string, child: ReactElement) => (inToast ? child : <Tip label={label}>{child}</Tip>);
  return (
    <span className="ml-1 flex shrink-0 items-center gap-0.5">
      <DropdownMenu modal={false} onOpenChange={onMenuOpenChange}>
        {named(
          "Snooze",
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" className={CORNER} aria-label="Snooze" data-testid="notification-snooze">
              <AlarmClock className="size-3.5" aria-hidden />
            </Button>
          </DropdownMenuTrigger>,
        )}
        <DropdownMenuContent
          align="end"
          side={inToast ? "top" : undefined}
          className={inToast ? "z-[1000000000]" : undefined}
          onPointerDown={inToast ? (e) => { e.stopPropagation(); } : undefined}
          onPointerMove={inToast ? (e) => { e.stopPropagation(); } : undefined}
          onPointerUp={inToast ? (e) => { e.stopPropagation(); } : undefined}
          onFocus={inToast ? (e) => { e.stopPropagation(); } : undefined}
          onBlur={inToast ? (e) => { e.stopPropagation(); } : undefined}
          data-testid="notification-snooze-menu"
        >
          <SnoozeItems id={id} onAct={onAct} />
        </DropdownMenuContent>
      </DropdownMenu>
      {named(
        "Dismiss",
        <Button
          variant="ghost"
          size="icon-xs"
          className={CORNER}
          aria-label="Dismiss"
          data-testid="notification-dismiss"
          onClick={() => {
            onAct?.();
            void dismissNotification(id);
          }}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>,
      )}
    </span>
  );
}
