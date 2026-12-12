import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "@cf/icons";
import { VirtualList, useDraft, useResource, view, type GetDashboardResponse, type MonthActivity } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { filtered, groups, key, queues, sections, target, type Row, type Section } from "./model.js";

export function Queue({ hosted }: { hosted: boolean }) {
  const { data, error } = useResource("pr.dashboard", { projects: true });
  if (!data) return <Empty title={error ? "Couldn’t load pull requests" : "Loading pull requests…"} detail={error} />;
  if (data.dashboardsDisabled) return <Empty title="Pull request dashboards are off" detail="Enable dashboards in Source control settings to see your queues." />;
  if (!data.authenticated) return <Empty title="Connect GitHub" detail={data.lastError || "Sign in with gh auth login to see your pull requests."} />;
  return <Board data={data} error={error} hosted={hosted} />;
}

function Chart({ months, metric, label }: { months: MonthActivity[]; metric: "commits" | "merged"; label: string }) {
  const values = months.map(month => month[metric]);
  const peak = Math.max(1, ...values);
  return <div className={"chart " + metric}>
    <div><div className="text-label">{label}</div>
      <strong className="text-display-sm">{values.reduce((sum, n) => sum + n, 0).toLocaleString()}</strong>
    </div>
    <div className="spark" role="img" aria-label={months.map(m => m.month + ": " + m[metric]).join(", ")}>
      {months.map(m => <span key={m.month} title={m.month + " · " + m[metric] + " " + label.toLowerCase()}
        style={{ height: Math.max(4, 100 * m[metric] / peak) + "%" }} />)}
    </div>
  </div>;
}

function Board({ data, error, hosted }: { data: GetDashboardResponse; error?: string; hosted: boolean }) {
  const now = useClock();
  const { run, message } = useActions();
  const [query, setQuery] = useDraft("query", "");
  const [repository, setRepository] = useDraft("repo", "");
  const [group, setGroup] = useDraft<Section | "all">("group", "all");
  const [attention, setAttention] = useDraft("attention", false);
  const search = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useDraft("cursor", "");
  const [focus, setFocus] = useState<string>();
  const rows = useMemo(() => queues(data), [data]);
  const repos = useMemo(() => [...new Set(groups.flatMap(g => rows[g].map(row => row.pr.repoSlug)))].sort(), [rows]);
  const matches = useMemo(() => filtered(rows, query, repository, attention), [rows, query, repository, attention]);
  const items = useMemo(() => {
    const entries = new Map<string, Row | Section>();
    const links: string[] = [];
    for (const section of groups) {
      if (group !== "all" && group !== section || !matches[section].length) continue;
      entries.set(section, section);
      for (const row of matches[section]) {
        const id = section + "-" + key(row.pr);
        entries.set(id, row);
        links.push(id);
      }
    }
    return { entries, links, ids: [...entries.keys()] };
  }, [matches, group]);

  const active = items.entries.has(cursor) ? cursor : items.links[0];
  useLayoutEffect(() => {
    if (!focus) return;
    const button = document.getElementById(focus);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }, [focus]);

  useEffect(() => {
    function navigate(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "/") {
        e.preventDefault();
        search.current?.select();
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
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [items, active, setCursor]);

  const months = data.stats?.months.filter(month => month.month).slice(0, 6).reverse();
  const issues = [...new Set([error, data.lastError, data.projectsLastError, data.stats?.lastError].filter(Boolean))];
  const filters = Boolean(query || attention || repository);
  const capped = [data.projectOpen, data.projectMerged].some(list => list && list.totalCount > list.pullRequests.length);
  const stale = data.fetchedAt && now - Date.parse(data.fetchedAt) > 300000;
  return <div className="board">
    <header className="headline">
      <h1 className="text-title">Pull requests</h1>
      <span className="text-body muted">{data.viewer?.login && "@" + data.viewer.login}</span>
      <span className={"push text-caption " + (stale ? "warning" : "muted")}>
        {data.fetchedAt ? <>Updated <Time value={data.fetchedAt} now={now} /></> : "Waiting for GitHub…"}
      </span>
    </header>
    {issues.map(issue => <p key={issue} className="alert warning" role="status">{issue}</p>)}
    {months?.length ? <section className="charts" aria-label={"Last " + months.length + " months"}>
      <Chart months={months} metric="merged" label="Merged PRs" />
      <Chart months={months} metric="commits" label="Commits" />
      <div className="period text-caption muted">{months[0]?.month} – {months.at(-1)?.month}</div>
    </section> : null}
    <div className="filters">
      <label className="search"><Search /><input type="search" ref={search} placeholder="Filter pull requests…" aria-label="Filter pull requests" maxLength={180}
        value={query} onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); } }} />
        <kbd aria-hidden="true">/</kbd></label>
      <select value={repository} aria-label="Repository" onChange={e => setRepository(e.target.value)}>
        <option value="">All repositories</option>
        {repository && !repos.includes(repository) && <option>{repository}</option>}
        {repos.map(repo => <option key={repo}>{repo}</option>)}
      </select>
      <button type="button" className="control" aria-pressed={attention}
        onClick={() => { setAttention(!attention); setGroup("all"); }}>Needs action</button>
      {filters && <button className="icon" aria-label="Clear filters" onClick={() => {
        setQuery(""); setRepository(""); setAttention(false);
      }}><X /></button>}
    </div>
    <nav className="tabs" aria-label="Pull request lists">
      <button aria-pressed={group === "all"} onClick={() => setGroup("all")}>All</button>
      {groups.map(g => <button key={g} aria-pressed={group === g} onClick={() => setGroup(g)}>
        {sections[g]} <span className="count">{matches[g].length}</span>
      </button>)}
    </nav>
    {message}
    {capped && <p className="muted text-caption">GitHub returned part of the project lists. Counts reflect loaded pull requests.</p>}
    {!items.links.length && <Empty title={filters ? "No matches" : data.fetchedAt ? "Nothing waiting here" : "Loading your queues…"}
      detail={filters ? "Clear the filters to see all pull requests." : undefined} />}
    <VirtualList label="Pull requests" items={items.ids} activeItem={focus ?? active} estimateSize={67} renderItem={id => {
      const item = items.entries.get(id);
      if (!item) return null;
      if (typeof item === "string") return <h2 className="section text-heading">{sections[item]} <span className="muted">{matches[item].length}</span></h2>;
      const { pr, status, reason } = item;
      return <button id={id} className="queue-row" tabIndex={id === active ? 0 : -1}
        onFocus={() => { if (cursor !== id) setCursor(id); setFocus(undefined); }}
        onClick={() => void run("open", () => hosted ? view.invoke("pr.show", target(pr)) :
          view.invoke("surface.open", { surface: "detail", ...target(pr) }))}>
        <PullIcon pr={pr} />
        <span className="description">
          <strong className="text-label">{pr.title || key(pr)}</strong>
          <span className="meta text-caption">
            <span>{key(pr)}</span>{pr.author && <span>@{pr.author}</span>}
            {reason && <span className="accent">{reason}</span>}
            {pr.partial && <span>Partial data</span>}
          </span>
        </span>
        <span className={"row-status text-caption " + status.tone}>{status.label}</span>
        <span className="numbers text-caption"><Rollup pr={pr} />{!pr.partial && <Changes pr={pr} />}</span>
        <Time now={now} value={pr.mergedAt || pr.updatedAt} />
      </button>;
    }} />
  </div>;
}
