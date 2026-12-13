import { useEffect, useRef, useState } from "react";
import { Check, Search, Users, X } from "@cf/icons";
import { usePreference, useView, view, type ReviewerCandidate } from "@cf/view";
import { Avatar } from "./images.js";
import { Modal, type EditorProps } from "./compose.js";
import { rememberReviewer, reviewAccess, reviewerKey, reviewers, teamLogin, type Reviewer } from "./feedback.js";

export function ReviewerPicker(props: EditorProps) {
  const { target, detail, actions, login } = props;
  const [input, setInput] = useState("");
  const [result, setResult] = useState<{ query: string; candidates?: ReviewerCandidate[]; error?: string }>();
  const shared = useView()?.controls?.recentReviewers;
  const [local, setRecent] = usePreference<Reviewer[]>("recentReviewers", []);
  const [confirmed, setConfirmed] = useState(new Map<string, boolean>());
  const list = useRef<HTMLDivElement>(null);
  const term = input.trim().replace(/^@/, "");
  const team = teamLogin(target.repo, term);
  const query = term.length < 2 || term.includes("/") ? "" : term;
  const permitted = props.writable && reviewAccess(detail, login).request;
  const { repo, number } = target;
  // Keep results in place during a write. A refresh that reorders people
  // under the pointer can send a second click to a different reviewer.
  useEffect(() => {
    setResult(undefined);
    if (!permitted) return;
    const cancel = new AbortController();
    const timer = setTimeout(async () => {
      const reply = await view.read("pr.reviewers", { repo, number, query }, cancel.signal);
      if (cancel.signal.aborted) return;
      if (!reply.ok) setResult({ query, error: reply.error });
      else if (reply.asked || reply.exitCode) setResult({ query, error: reply.message || "Reviewer search unavailable" });
      else setResult({ query, candidates: reply.data.candidates });
    }, query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      cancel.abort();
    };
  }, [query, repo, number, login, permitted]);
  const [available, requested] = reviewers(detail.pullRequest!.author, detail.reviewers, result?.candidates ?? [], shared ?? local, query || team, team);

  async function toggle(person: Reviewer, requested: boolean) {
    if (actions.busy || !permitted) return;
    const { kind, login } = person;
    const ok = await actions.run(reviewerKey(person), () =>
      view.invoke("pr.review.request", { ...target, login, kind, requested }),
      (requested ? "Requested review from @" : "Withdrew request for @") + login);
    if (!ok) return;
    setConfirmed(prev => new Map(prev).set(reviewerKey(person), requested));
    if (requested && !shared) setRecent(prev => rememberReviewer(prev, person));
  }

  function group(title: string, rows: typeof available) {
    if (!rows.length) return null;
    return <section>
      <h3 className="text-label muted">{title}</h3>
      {rows.map(({ person, requested: pending, label }) => {
        const key = reviewerKey(person);
        const requested = confirmed.get(key) ?? pending;
        const action = requested ? "Withdraw" : label === "Re-request" ? label : "Request";
        return <div className="candidate" key={key}>
          <button className="pick" aria-label={action + " review from @" + person.login}
            aria-disabled={!!actions.busy} onClick={e => { if (e.detail < 2) void toggle(person, !requested); }}>
            {person.kind === "team" ? <Users /> : requested ? <Check className="success" /> : <Avatar login={person.login} />}
            <span><strong>@{person.login}</strong>{person.name && <small>{person.name}</small>}</span>
            <span className="push text-caption">{actions.busy === key ? "Updating…" : action}</span>
          </button>
          {!requested && label === "Recent" && <button className="icon" aria-label={"Forget @" + person.login}
            onClick={() => {
              if (shared) view.forgetReviewer?.(person.login, person.kind);
              else setRecent(prev => prev.filter(p => reviewerKey(p) !== key));
            }}><X /></button>}
        </div>;
      })}
    </section>;
  }
  return <Modal {...props} title="Manage reviewers">
    <div className="search">
      <Search />
      <input data-focus placeholder="Find people or enter org/team" aria-label="Find reviewers"
        value={input} disabled={!permitted} onChange={e => setInput(e.target.value)}
        onKeyDown={e => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            list.current?.querySelector<HTMLButtonElement>(".pick")?.focus();
          }
        }} />
    </div>
    <div className="candidates" ref={list} onKeyDown={e => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".pick")];
      const next = buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1);
      if (next < 0) e.currentTarget.parentElement?.querySelector("input")?.focus();
      else buttons[next]?.focus();
    }}>
      {!permitted ? <p className="warning">A current, open pull request and write access are required.</p> :
        term.includes("/") && !team ? <p>Enter a team as {target.repo.split("/")[0]}/team.</p> :
        result?.query !== query ? <p role="status">Finding reviewers…</p> :
        result.error ? <p role="alert" className="error">{result.error}</p> : <>
          {group(team ? "Team" : query ? "Search results" : "Suggested and recent", available)}
          {!available.length && <p role="status" className="muted">{query || team ? "No other matches" : "Type at least two characters to search."}</p>}
          {group("Review requests", requested)}
        </>}
    </div>
  </Modal>;
}
