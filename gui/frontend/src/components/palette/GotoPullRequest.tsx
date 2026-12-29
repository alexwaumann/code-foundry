import { memo, useMemo, useState } from "react";
import { PrStateIcon } from "@/lib/pr/PrBits";
import { useNow } from "@/lib/clock";
import { gotoPullRequests, prRowStatus, rankShape, repoLabels, type GotoPrHit } from "@/lib/gotoPullRequest";
import { knownTitle, type KnownPr } from "@/lib/knownPrs";
import { stillOpen } from "@/lib/pr/palettePick";
import { openGotoPullRequest, usePrStatusViewer } from "@/stores/gotoPullRequest";
import { pickRow, useGotoPickStore, type PullRequestSections } from "@/stores/gotoPick";
import { useKnownPullRequests, useReadUntitled } from "@/stores/knownPrs";
import { useUiStore } from "@/stores/ui";
import { GotoList, GotoRow, MatchedText, PickLead } from "./GotoList";

/**
 * One pull request: its state icon in its state's colour, `#N` muted, the title with the
 * query's match emphasized, and on the right, muted, the repository and a short status in
 * the Pull Requests page's words (lib/gotoPullRequest prRowStatus). One nothing has read yet
 * shows its number and repository only. A pick's reason (why the row is dimmed) takes the
 * status's place: it is what matters for the pick, often says what the status says, and both
 * would not fit beside a title.
 */
const PrItem = memo(function PrItem({ k, match, repo, status, reason = "" }: { k: KnownPr; match: readonly [number, number] | null; repo: string; status: string | null; reason?: string }) {
  const title = knownTitle(k);
  return (
    <GotoRow
      icon={<PrStateIcon state={k.pr?.state ?? "unknown"} draft={k.pr?.draft ?? false} />}
      label={
        <>
          <span className="mr-2 font-normal text-cf-text-muted tabular-nums" data-testid="goto-pr-number">
            #{k.number}
          </span>
          {title !== "" && <MatchedText text={title} match={match} />}
        </>
      }
      meta={status === null || reason !== "" ? repo : `${repo} · ${status}`}
      dimmed={reason || false}
    />
  );
});

/** hits in the order of their sections' titles, each section as ranked; those in none last. */
function inSections(hits: readonly GotoPrHit[], sections: PullRequestSections | undefined): readonly GotoPrHit[] {
  if (!sections) return hits;
  const at = (h: GotoPrHit) => {
    const i = sections.titles.indexOf(sections.of(h.known));
    return i < 0 ? sections.titles.length : i;
  };
  return hits.map((h, i) => ({ h, i, s: at(h) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.h);
}

/** Reads the detail of the rows on screen that have no title yet (stores/knownPrs useReadUntitled), within its caps. */
function ReadUntitled({ rows }: { rows: readonly KnownPr[] }) {
  useReadUntitled(rows);
  return null;
}

/** The chip before the field when the page was reached by typing a number in the command list. */
const LEAD = (
  <span className="shrink-0 rounded-sm bg-cf-control-hover px-1.5 py-0.5 text-body-sm whitespace-nowrap text-cf-text" data-testid="goto-lead">
    Go to Pull Request
  </span>
);

/**
 * Go to Pull Request (pr.goto): every pull request the GUI knows (stores/knownPrs, the one
 * list the `#` card reads), in every repository, in one flat list ranked by
 * lib/gotoPullRequest. Enter opens the pull request in its tab. Reached from the command
 * list by typing a number (`palette.fromCommands`), it starts with that query, names itself
 * in a chip and goes back on Backspace in the empty field.
 */
export function GotoPullRequest() {
  // The query typed in the command list before it became this page; "" from pr.goto.
  const [query, setQuery] = useState(() => useUiStore.getState().palette.query);
  const fromCommands = useUiStore((s) => s.palette.fromCommands === true);
  // Holds the dashboard's watch and the project-wide lease while the page is open.
  const { list, loaded } = useKnownPullRequests(true);
  // Ranked from the list as it is when the page opens, and again when a pull request comes or
  // goes, gains its title or changes state: never on an update time alone, which every poll
  // moves and which would reorder the rows under the keys. Each row reads its read live.
  const shape = rankShape(list);
  // oxlint-disable-next-line react/exhaustive-deps -- shape is the trigger: the list as it is then is ranked.
  const all = useMemo(() => list, [shape]);
  // A pick's sections (stores/gotoPick): its rows in their sections' order, each as ranked.
  const pick = useGotoPickStore((s) => s.pick);
  const sections = pick?.sections;
  const openOnly = pick?.openOnly === true;
  const ranked = useMemo(() => (openOnly ? all.filter(stillOpen) : all), [all, openOnly]);
  const hits = useMemo(() => inSections(gotoPullRequests(ranked, query), sections), [ranked, query, sections]);
  const live = useMemo(() => new Map(list.map((k) => [k.key, k])), [list]);
  const repos = useMemo(() => repoLabels(ranked.map((k) => k.slug)), [ranked]);
  const viewer = usePrStatusViewer();
  const now = useNow(30_000);
  const back = useMemo(
    () => ({
      label: "back to commands",
      run: () => {
        useUiStore.getState().backToCommands();
      },
    }),
    [],
  );
  const empty =
    !loaded && list.length === 0 ? "Loading pull requests…" : query.trim() !== "" ? (openOnly ? "No open pull requests match." : "No pull requests match.") : openOnly ? "No open pull requests." : "No pull requests yet.";
  return (
    <GotoList<GotoPrHit>
      page="pullrequests"
      items={hits}
      keyOf={(h) => h.known.key}
      renderItem={(h) => {
        const k = live.get(h.known.key) ?? h.known;
        return <PrItem k={k} match={h.match} repo={repos.get(k.slug) ?? k.slug} status={prRowStatus(k.pr, viewer, now)} reason={pick?.reason?.(k, viewer) ?? ""} />;
      }}
      onOpen={(h) => {
        if (pick) pickRow(`${h.known.slug}#${String(h.known.number)}`);
        else openGotoPullRequest(h.known.slug, h.known.number);
      }}
      query={query}
      onQueryChange={setQuery}
      placeholder="Number or title…"
      label="Go to a pull request"
      empty={empty}
      {...(fromCommands ? { lead: LEAD, back } : {})}
      {...(pick && { lead: <PickLead kind="pull request" caller={pick.caller} purpose={pick.purpose} />, enter: "pick" })}
      {...(sections && { groupOf: (h: GotoPrHit) => sections.of(h.known) })}
      onScreen={(shown) => <ReadUntitled rows={shown.map((h) => live.get(h.known.key) ?? h.known)} />}
    />
  );
}
