import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@cf/ui";
import { ExternalLink, GitPullRequest, Search, X } from "@cf/icons";
import { VirtualList, useDraft, view, type PullRequestTarget } from "@cf/view";
import { columns } from "./columns.js";
import { Cells, TableHeading } from "./queueTable.js";
import { useWidth } from "./width.js";
import { Charts } from "./charts.js";
import { Empty, Time, useActions, useClock } from "./common.js";
import { queueItems, summaries, updated } from "./dashboard.js";
import { useBoard, useStatus, type Board as Lists } from "./data.js";
import { filtered, groups, key, queues, sections, target, type Section } from "./model.js";

export function Queue({ hosted }: { hosted: boolean }) {
  const { data, error } = useBoard();
  const status = useStatus().data;
  if (status?.dashboardsDisabled) return <Empty title="Pull request dashboards are off" detail="Enable dashboards in Source control settings to see your queues." />;
  if (!data || !status) return <Empty title={error ? "Couldn’t load pull requests" : "Loading pull requests…"} detail={error} />;
  const cached = status.fetchedAt || status.projectsFetchedAt || data.reviewRequested.length || data.authored.length ||
    data.reviewed.length || data.recentlyMerged.length || data.projectOpen?.pullRequests.length || data.projectMerged?.pullRequests.length;
  if (!cached) {
    if (!status.authenticated) return <Empty title="Connect GitHub" detail={status.lastError || "Sign in with gh auth login to see your pull requests."} />;
    const issue = error || status.lastError || status.projectsLastError;
    return <Empty title={issue ? "Couldn’t load pull requests" : "Loading pull requests…"} detail={issue} />;
  }
  return <Board data={data} hosted={hosted} />;
}

function Freshness({ now }: { now: number }) {
  const { data } = useStatus();
  const fetchedAt = data && updated(data);
  const stale = fetchedAt && now - Date.parse(fetchedAt) > 300000;
  return <span className={stale ? "warning" : ""}>
    {fetchedAt ? <>updated <Time value={fetchedAt} now={now} relative />{stale && " · stale"}</> : "Waiting for GitHub…"}
  </span>;
}

function Problems() {
  const { data, error } = useStatus();
  const issues = [...new Set([error, data?.lastError, data?.projectsLastError, data?.stats?.lastError].filter(Boolean))];
  if (!data || data.authenticated && !issues.length) return null;
  return <div className="alert warning" role="status">
    {!data.authenticated && <p>GitHub is disconnected. Showing cached results. Run <code>gh auth login</code> to reconnect.</p>}
    {issues.map(issue => <p key={issue}>{issue}</p>)}
  </div>;
}

function Board({ data, hosted }: { data: Lists; hosted: boolean }) {
  const now = useClock();
  const { run, message } = useActions();
  const [query, setQuery] = useDraft("query", "");
  const [repository, setRepository] = useDraft("repo", "");
  const [group, setGroup] = useDraft<Section | "all">("group", "all");
  const [attention, setAttention] = useDraft("attention", false);
  const [board, width] = useWidth();
  const layouts = useMemo(() => new Map(groups.map(g => [g, columns(g, width)])), [width]);
  const [showFilters, toggleFilters] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => view.setTabMenu?.([
    { id: "filter", label: "Filter pull requests", onSelect: () => {
      toggleFilters(true);
      requestAnimationFrame(() => search.current?.focus());
    } },
    { id: "clear", label: "Clear filters", disabled: !query && !repository && !attention && group === "all", onSelect: () => {
      setQuery(""); setRepository(""); setAttention(false); setGroup("all");
    } },
  ]), [query, repository, attention, group]);
  const [cursor, setCursor] = useDraft("cursor", "");
  const [focus, setFocus] = useState<string>();
  const rows = useMemo(() => queues(data), [data]);
  const repos = useMemo(() => [...new Set(groups.flatMap(g => rows[g].map(row => row.pr.repoSlug.toLowerCase())))].sort(), [rows]);
  const filters = Boolean(query.trim() || attention || repository);
  const matches = useMemo(() => filtered(rows, query, repository, attention), [rows, query, repository, attention]);
  const summary = useMemo(() => summaries(data, matches, filters), [data, matches, filters]);
  const selected = group !== "all" && summary[group]?.count ? group : "all";
  useEffect(() => { if (selected !== group) setGroup("all"); }, [selected, group, setGroup]);
  const items = useMemo(() => queueItems(matches, summary, selected, filters), [matches, summary, selected, filters]);
  const active = items.entries.has(cursor) ? cursor : items.links[0];

  useLayoutEffect(() => {
    if (showFilters) search.current?.focus();
  }, [showFilters]);

  useLayoutEffect(() => {
    if (!focus) return;
    const button = document.getElementById(focus);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
    setFocus(undefined);
  }, [focus]);

  useEffect(() => {
    function navigate(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "/") {
        e.preventDefault();
        toggleFilters(true);
        search.current?.focus();
        search.current?.select();
        return;
      }
      if (e.key === "Escape" && (showFilters || filters || selected !== "all")) {
        e.preventDefault();
        if (selected !== "all") setGroup("all");
        else { setQuery(""); setRepository(""); setAttention(false); toggleFilters(false); }
        return;
      }
      const { links } = items;
      if (!links.length) return;
      const index = active ? links.indexOf(active) : 0;
      const focused = document.activeElement?.id === active;
      let next: string | undefined;
      switch (e.key) {
        case "j": case "ArrowDown": next = links[Math.min(links.length - 1, index + Number(focused))]; break;
        case "k": case "ArrowUp": next = links[Math.max(0, index - Number(focused))]; break;
        case "Home": next = links[0]; break;
        case "End": next = links.at(-1); break;
        default: return;
      }
      if (next) {
        e.preventDefault();
        setCursor(next);
        setFocus(next);
      }
    }
    // Consume local shortcuts before unhandled chords reach the shell.
    document.addEventListener("keydown", navigate);
    return () => document.removeEventListener("keydown", navigate);
  }, [items, active, setCursor, filters, showFilters, selected, setGroup, setQuery, setRepository, setAttention]);

  // WebKit can synthesize a pointer move under a stationary mouse after
  // a keyboard jump. Let the focused row keep its dwell while scrolling.
  const pointer = useRef("");
  const hint = useRef(() => {});
  const scrolling = useRef(0);
  function leave() {
    if (pointer.current) hint.current();
    pointer.current = "";
  }
  useEffect(() => {
    function scrolled() {
      scrolling.current = performance.now() + 150;
      leave();
    }
    window.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      window.removeEventListener("scroll", scrolled);
      hint.current();
    };
  }, []);
  function prefetch(pr: PullRequestTarget) {
    hint.current();
    hint.current = view.prefetch("pr.detail", pr);
  }

  const partial = summary.projects.capped || summary.merged.capped;
  return <>
    <header className="headline queue-title">
      <GitPullRequest className="muted" /><h1 className="text-heading">Pull Requests</h1>
      <Button size="icon-xs" variant="ghost" className="push" aria-label="Filter pull requests" aria-keyshortcuts="/" title="Filter pull requests (/)"
        aria-expanded={showFilters || filters} onClick={() => {
          if (filters) search.current?.focus();
          else toggleFilters(!showFilters);
        }}><Search /></Button>
      <span className="text-caption muted freshness">
        {data.viewer?.login && <><code>@{data.viewer.login}</code> · </>}
        <Freshness now={now} />
      </span>
    </header>
    <div className="board" ref={board}>
    <Problems />
    <Charts data={data} now={now} />
    {(showFilters || filters) && <div className="filters">
      <label className="search"><Search /><input type="search" ref={search} placeholder="Filter pull requests…" aria-label="Filter pull requests" maxLength={180}
        value={query} onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (query) setQuery("");
            else { e.currentTarget.blur(); toggleFilters(false); }
          } else if (e.key === "ArrowDown" && items.links[0]) {
            e.preventDefault();
            setFocus(items.links[0]);
          }
        }} />
        <kbd aria-hidden="true">/</kbd></label>
      <select value={repository} aria-label="Repository" onChange={e => setRepository(e.target.value)}>
        <option value="">All repositories</option>
        {repository && !repos.includes(repository) && <option>{repository}</option>}
        {repos.map(repo => <option key={repo}>{repo}</option>)}
      </select>
      <button type="button" className="control" aria-pressed={attention}
        onClick={() => { setAttention(!attention); setGroup("all"); }}>Needs action</button>
      <button className="icon" aria-label="Clear filters" onClick={() => {
        setQuery(""); setRepository(""); setAttention(false); setGroup("all"); toggleFilters(false);
      }}><X /></button>
    </div>}
    <nav className="queue-groups" aria-label="Pull request lists">
      {groups.map(g => <button key={g} aria-pressed={selected === g} disabled={!summary[g].count}
        onClick={() => setGroup(selected === g ? "all" : g)}>
        <span className="text-body-sm muted">{sections[g]}</span>
        <strong className={"text-display-sm" + (g === "needs" && summary[g].count ? " warning" : "")}>{summary[g].count.toLocaleString()}</strong>
        <small className="muted text-caption" title={summary[g].subtitle}>{summary[g].subtitle}</small>
      </button>)}
    </nav>
    {message}
    {filters && partial && <p className="muted text-caption">Filters and counts cover loaded results only. Clear filters to see the full project searches.</p>}
    {!items.ids.length && <Empty title={filters ? "No matches" : "Nothing waiting here"}
      detail={filters ? "Clear the filters to see all pull requests." : undefined} />}
    <VirtualList label="Pull requests" items={items.ids} activeItem={focus ?? active} estimateSize={28} renderItem={(id, index) => {
      const item = items.entries.get(id);
      if (!item) return null;
      const nav = { id, tabIndex: id === active ? 0 : -1, onFocus: () => { if (cursor !== id) setCursor(id); } };
      if (item.kind === "section") return <TableHeading section={item.section} layout={layouts.get(item.section)!} {...summary[item.section]} />;
      if (item.kind === "repo") return <h3 className="repo-group text-label">{item.slug} <span className="muted">{item.count}</span></h3>;
      if (item.kind === "cap") {
        const { search, section } = item;
        return <div className="cap muted text-caption">
          Showing {matches[section].length} of {summary[section].count}
          {search && <button {...nav} className="text-link" onClick={() => void run("search", () => view.invoke("pr.search.open", { kind: search }))}>
            See all on GitHub <ExternalLink /></button>}
        </div>;
      }
      const { pr, involved } = item.row;
      const layout = layouts.get(item.section)!;
      const next = items.ids[index + 1];
      const last = !next || items.entries.get(next)?.kind === "section";
      const external = () => void run("github", () => view.invoke("pr.github.open", target(pr)));
      return <button {...nav} className={"queue-row text-body" + (last ? " last" : "")} style={layout.style}
        data-quiet={item.section === "reviewed" || (item.section === "merged" && !involved)}
        aria-description={[key(pr), pr.author, involved && "involving you", pr.partial && "partial data"].filter(Boolean).join(", ")}
        aria-keyshortcuts="Meta+Enter"
        onPointerMove={e => {
          if (pointer.current === id || (!e.movementX && !e.movementY) || performance.now() < scrolling.current) return;
          pointer.current = id;
          prefetch(target(pr));
        }}
        onPointerLeave={leave}
        onFocus={() => {
          nav.onFocus();
          pointer.current = "";
          scrolling.current = performance.now() + 150;
          prefetch(target(pr));
        }}
        onBlur={() => hint.current()}
        onKeyDown={e => {
          if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!e.repeat) external();
          }
        }}
        onClick={e => e.metaKey ? external() : void run("open", () => hosted ? view.invoke("pr.show", target(pr)) :
          view.invoke("surface.open", { surface: "detail", ...target(pr) }))}>
        <Cells layout={layout} row={item.row} viewer={data.viewer?.login} now={now} />
      </button>;
    }} />
    </div>
  </>;
}
