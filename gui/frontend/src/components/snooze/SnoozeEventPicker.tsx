import { useMemo, useState } from "react";
import { GotoList, GotoRow } from "@/components/palette/GotoList";
import { DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import type { DialogRenderProps } from "@/lib/openDialog";
import { eventRowMatches, moreEventRows, type EventRow, type SnoozeEventPick } from "@/lib/snoozeEvents";
import { useSnoozeEvents } from "@/stores/snoozeEvents";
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
 * "deploy"); Enter or a click picks it.
 */
function EventList({ threadId, onPick, onCancel }: { threadId: string; onPick: (pick: SnoozeEventPick) => void; onCancel: () => void }) {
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
        onPick(r.pick);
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
        <DialogButtons className="mt-0 border-t px-5 py-3">
          <DialogButton onClick={onCancel} data-testid="snooze-event-cancel">
            Cancel
          </DialogButton>
        </DialogButtons>
      }
    />
  );
}

/** What More events is opened with (./openSnoozeEventPicker.ts): the thread it snoozes. */
export interface SnoozeEventPickerProps {
  threadId: string;
}

/**
 * More events… from the Until event menu (./openSnoozeEventPicker.ts): a picker like ⌘K's in the
 * dialog frame, the thread's name under its title. It answers with the event picked, which its opener
 * snoozes until (thread.snooze): a second Enter while it fades out answers nothing. The field and the
 * list run edge to edge, so the frame's padding is the header's and the footer's own.
 */
export function SnoozeEventPickerDialog({ props: { threadId }, resolve, cancel }: DialogRenderProps<SnoozeEventPickerProps, SnoozeEventPick>) {
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  return (
    <DialogContent className="overflow-hidden p-0" data-testid="snooze-event-dialog" data-thread={threadId}>
      <DialogHeader className="min-w-0 border-b px-5 pt-5 pb-3">
        <DialogTitle>Snooze until</DialogTitle>
        <DialogSubtitle>
          <DialogDescription className="truncate" data-testid="snooze-event-thread">
            {name || threadId}
          </DialogDescription>
        </DialogSubtitle>
      </DialogHeader>
      <EventList threadId={threadId} onPick={resolve} onCancel={cancel} />
    </DialogContent>
  );
}
