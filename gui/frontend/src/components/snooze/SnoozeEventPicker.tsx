import { useMemo, useState } from "react";
import { GotoList, GotoRow } from "@/components/palette/GotoList";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { eventRowMatches, moreEventRows, type EventRow } from "@/lib/snoozeEvents";
import { closeSnoozeEventPicker, snoozeEventPickerOpen, snoozeThreadUntilEvent, useSnoozeEventPickerStore, useSnoozeEvents } from "@/stores/snoozeEvents";
import { useThreadsStore } from "@/stores/threads";
import { SnoozeEventIcon } from "./SnoozeEventIcon";

/** The field's placeholder. */
export const EVENT_FILTER = "Find an event";

const keyOf = (r: EventRow) => r.key;
const groupOf = (r: EventRow) => r.group;
const renderRow = (r: EventRow) => (
  <GotoRow
    icon={<SnoozeEventIcon kind={r.pick.kind} condition={r.pick.kind === "pr" ? r.pick.condition : ""} className="size-3.5 text-cf-text-muted" />}
    label={r.label}
    {...(r.hint ? { meta: r.hint } : {})}
  />
);

/**
 * The list, on the palette's go-to parts (components/palette/GotoList.tsx): every event the
 * thread can wait on now (lib/snoozeEvents.ts moreEventRows), grouped by pull request then
 * Plugins, checked in Settings or not. Typing filters on the words of each row ("812 merged",
 * "deploy"); Enter or a click snoozes until it (thread.snooze).
 */
function EventList({ threadId, inView }: { threadId: string; inView: boolean }) {
  const evs = useSnoozeEvents(threadId);
  const rows = useMemo(() => (evs ? moreEventRows(evs) : []), [evs]);
  const [query, setQuery] = useState("");
  const shown = query === "" ? rows : rows.filter((r) => eventRowMatches(r, query));
  return (
    <GotoList<EventRow>
      items={shown}
      keyOf={keyOf}
      renderItem={renderRow}
      onOpen={(r) => {
        // The list is still drawn while the dialog fades out: a second Enter there picks nothing.
        if (!snoozeEventPickerOpen()) return;
        closeSnoozeEventPicker();
        void snoozeThreadUntilEvent(threadId, r.pick, { inView });
      }}
      query={query}
      onQueryChange={setQuery}
      placeholder={EVENT_FILTER}
      label="Snooze until an event"
      empty={evs === undefined ? "Loading…" : "No event matches."}
      page="snooze-event"
      groupOf={groupOf}
      fit
      footer={
        <div className="flex justify-end border-t px-3 py-2">
          <Button variant="ghost" size="sm" onClick={closeSnoozeEventPicker} data-testid="snooze-event-cancel">
            Cancel
          </Button>
        </div>
      }
    />
  );
}

/** More events… from the Until event menu (stores/snoozeEvents.ts): a picker like ⌘K's, the thread's name under its title. */
export function SnoozeEventPicker() {
  const open = useSnoozeEventPickerStore((s) => s.open);
  const threadId = useSnoozeEventPickerStore((s) => s.threadId);
  const inView = useSnoozeEventPickerStore((s) => s.inView);
  const seq = useSnoozeEventPickerStore((s) => s.seq);
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) closeSnoozeEventPicker();
      }}
    >
      <DialogContent className="max-w-[448px] overflow-hidden p-0" data-testid="snooze-event-dialog" data-thread={threadId}>
        <div className="flex min-w-0 flex-col gap-1 border-b px-4 pt-4 pb-3">
          <DialogTitle>Snooze until</DialogTitle>
          <DialogDescription className="truncate text-cf-text-muted" data-testid="snooze-event-thread">
            {name || threadId}
          </DialogDescription>
        </div>
        {open && <EventList key={seq} threadId={threadId} inView={inView} />}
      </DialogContent>
    </Dialog>
  );
}
