import { memo, useMemo, useState } from "react";
import { AlarmClock } from "lucide-react";
import { RowStatusIcon } from "@/components/sidebar/SidebarRow";
import { useThreadPlace } from "@/components/thread/useThreadPlace";
import { isSnoozed } from "@/lib/snooze";
import { gotoMatch, gotoThreads, type GotoThreadHit } from "@/lib/gotoThread";
import { gotoCandidatesNow, openGotoThread } from "@/stores/gotoThread";
import { pickRow, useGotoPickStore } from "@/stores/gotoPick";
import { useThreadsStore, type ThreadsData } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { GotoList, GotoRow, MatchedText, PickLead } from "./GotoList";

/** What re-ranks the page, as one string: each thread's id, name, archived and snoozed. */
function listedKey(s: ThreadsData): string {
  return s.order
    .map((id) => {
      const t = s.byId[id];
      return t === undefined ? id : `${id}\u0000${t.name}\u0000${t.archivedAtMs === null ? "" : "a"}${isSnoozed(t) ? "s" : ""}`;
    })
    .join("\n");
}

/** Where the thread runs, as the sidebar names it: the workspace set's label, the project, or "No project". */
function Place({ id }: { id: string }) {
  const place = useThreadPlace(id);
  return <>{place.set ?? place.project}</>;
}

/** The thread's name (its id while unnamed) with the query's match emphasized; read live, so a rename shows at once. */
function Name({ id, query }: { id: string; query: string }) {
  const name = useThreadsStore((s) => s.byId[id]?.name ?? "") || id;
  return <MatchedText text={name} match={gotoMatch(name, query)} />;
}

/**
 * One thread: its status icon as the sidebar row draws it (a snoozed thread: the snoozed
 * mark, the row dimmed), its name, and its place on the right, muted. No status words, no
 * pull request tags: the icon says the status. A pick's reason ("Linked") dims it too, and
 * is said after the place.
 */
const ThreadItem = memo(function ThreadItem({ id, snoozed, query, reason }: { id: string; snoozed: boolean; query: string; reason: string }) {
  return (
    <GotoRow
      icon={snoozed ? <AlarmClock className="size-3.5 shrink-0 text-cf-icon-muted" aria-label="snoozed" data-testid="goto-snoozed" /> : <RowStatusIcon id={id} />}
      label={<Name id={id} query={query} />}
      meta={<Place id={id} />}
      dimmed={reason || snoozed}
    />
  );
});

/**
 * Go to Thread (thread.goto): every thread that is not archived in one flat list, ranked by
 * lib/gotoThread (snoozed last, best match, the current space's first, most recent). Enter
 * opens the thread as its sidebar row would.
 */
export function GotoThread() {
  // thread.goto's query, if it gave one.
  const [query, setQuery] = useState(() => useUiStore.getState().palette.query);
  // Ranked from the stores as they are when the page opens, and again when a thread comes or
  // goes, is renamed, archived or snoozed: never on activity alone, which would reorder the rows
  // under the keys while threads work.
  const listed = useThreadsStore(listedKey);
  // oxlint-disable-next-line react/exhaustive-deps -- listed is the trigger: the getter reads the stores.
  const candidates = useMemo(() => gotoCandidatesNow(), [listed]);
  const hits = useMemo(() => gotoThreads(candidates, query), [candidates, query]);
  // Enter picks the thread for whoever asked (stores/gotoPick), and opens nothing.
  const pick = useGotoPickStore((s) => s.pick);
  return (
    <GotoList<GotoThreadHit>
      page="threads"
      items={hits}
      keyOf={(h) => h.candidate.id}
      renderItem={(h) => <ThreadItem id={h.candidate.id} snoozed={h.candidate.snoozed} query={query} reason={pick?.refused?.[h.candidate.id] || pick?.threadReason?.(h.candidate.id) || ""} />}
      onOpen={(h) => {
        if (!pick) openGotoThread(h.candidate.id);
        else if (!pick.refused?.[h.candidate.id]) pickRow(h.candidate.id);
      }}
      pickable={(h) => !pick?.refused?.[h.candidate.id]}
      query={query}
      onQueryChange={setQuery}
      placeholder="Go to a thread…"
      label="Go to a thread"
      empty={query.trim() === "" ? "No threads yet." : "No threads match."}
      {...(pick && { lead: <PickLead kind="thread" caller={pick.caller} purpose={pick.purpose} />, enter: "pick" })}
    />
  );
}
