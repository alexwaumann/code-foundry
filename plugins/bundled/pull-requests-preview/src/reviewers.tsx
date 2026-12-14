import { Button, Popover, PopoverContent, PopoverTrigger, Command, CommandInput, CommandList, CommandGroup, CommandItem } from "@cf/ui";
import { useEffect, useState } from "react";
import { Check, Plus, Users, X } from "@cf/icons";
import { usePreference, useView, view, type ReviewerCandidate } from "@cf/view";
import { Avatar } from "./images.js";
import type { EditorProps } from "./compose.js";
import { rememberReviewer, reviewAccess, reviewerKey, reviewers, teamLogin, type Reviewer } from "./feedback.js";

export function ReviewerPicker(props: EditorProps) {
  return <Popover>
    <PopoverTrigger asChild>
      <Button size="icon-xs" variant="ghost" title="Manage reviewers" aria-label="Manage reviewers"
        disabled={!props.writable || !!props.actions.busy}><Plus /></Button>
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={4} className="reviewer-picker w-72 p-0" aria-label="Manage reviewers">
      <ReviewerSearch {...props} />
    </PopoverContent>
  </Popover>;
}

function ReviewerSearch(props: EditorProps) {
  const { target, detail, actions, login } = props;
  const [input, setInput] = useState("");
  const [result, setResult] = useState<{ query: string; candidates?: ReviewerCandidate[]; error?: string }>();
  const shared = useView()?.controls?.recentReviewers;
  const [local, setRecent] = usePreference<Reviewer[]>("recentReviewers", []);
  const [confirmed, setConfirmed] = useState(new Map<string, boolean>());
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
    return <CommandGroup heading={title}>
      {rows.map(({ person, requested: pending, label }) => {
        const key = reviewerKey(person);
        const requested = confirmed.get(key) ?? pending;
        const action = requested ? "Withdraw" : label === "Re-request" ? label : "Request";
        return <div className="candidate" key={key}>
          <CommandItem value={key} className="min-w-0 flex-1" aria-label={action + " review from @" + person.login}
            disabled={!!actions.busy} onSelect={() => void toggle(person, !requested)}>
            {person.kind === "team" ? <Users /> : requested ? <Check className="success" /> : <Avatar login={person.login} />}
            <span><strong>@{person.login}</strong>{person.name && <small>{person.name}</small>}</span>
            <span className="push text-caption">{actions.busy === key ? "Updating…" : action}</span>
          </CommandItem>
          {!requested && label === "Recent" && <button className="icon" aria-label={"Forget @" + person.login}
            onClick={() => {
              if (shared) view.forgetReviewer?.(person.login, person.kind);
              else setRecent(prev => prev.filter(p => reviewerKey(p) !== key));
            }}><X /></button>}
        </div>;
      })}
    </CommandGroup>;
  }
  return <Command shouldFilter={false} label="Manage reviewers">
    <CommandInput placeholder="Find people or enter org/team" aria-label="Find reviewers"
      value={input} disabled={!permitted} onValueChange={setInput} />
    <CommandList>
      {!permitted ? <p className="warning">A current, open pull request and write access are required.</p> :
        term.includes("/") && !team ? <p>Enter a team as {target.repo.split("/")[0]}/team.</p> :
        result?.query !== query ? <p role="status">Finding reviewers…</p> :
        result.error ? <p role="alert" className="error">{result.error}</p> : <>
          {group(team ? "Team" : query ? "Search results" : "Suggested and recent", available)}
          {!available.length && <p role="status" className="muted">{query || team ? "No other matches" : "Type at least two characters to search."}</p>}
          {group("Review requests", requested)}
        </>}
    </CommandList>
  </Command>;
}
