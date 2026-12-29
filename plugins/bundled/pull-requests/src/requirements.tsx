import { useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, ExternalLink, Eye, ShieldAlert } from "@cf/icons";
import { view, useView } from "@cf/view";
import { useWork, type Detail } from "./data.js";
import type { Links } from "./discussion.js";
import type { EditorProps } from "./compose.js";
import { checkSummary, checkTone, readiness, taskButton } from "./readiness.js";

/** seeded: of a pull request's row while its detail is on its way (seedDetail), drawn without buttons. */
type Props = Omit<EditorProps, "close"> & { links: Links; seeded?: boolean };

function Runs({ detail, links, fix, seeded }: { detail: Detail; links: Links; fix?: { label: string; run: () => void }; seeded?: boolean }) {
  const [all, expand] = useState(false);
  const { items: checkRuns, more: checkRunsTruncated } = detail.commit.checks;
  const summary = checkSummary(detail);
  const { total, text, failure, waiting, passed } = summary;
  if (!failure && !waiting && !total && !checkRunsTruncated) return null;
  const Icon = failure ? CircleX : waiting ? CircleDashed : passed ? CircleCheck : CircleDashed;
  const tone = failure ? "error" : waiting ? "warning" : passed ? "success" : "muted";
  const visible = checkRuns.filter(c => all || checkTone(c) === "pending" || checkTone(c) === "error");
  return <section className="requirement">
    <Icon className={tone} />
    <div className="condition">
      <strong>{text}</strong>{summary.detail && <span className="muted"> · {summary.detail}</span>}
      {visible.map((check, i) => {
        const outcome = checkTone(check);
        const skip = outcome === "skipped";
        const Mark = skip ? CircleDashed : outcome === "pending" ? CircleDot : outcome === "approval" ? ShieldAlert :
          outcome === "success" ? CircleCheck : CircleX;
        const label = check.name || check.workflow || check.app || "Check";
        const result = outcome === "pending" ? check.status : check.conclusion;
        return <div key={i} className="check">
          <Mark className={outcome === "pending" || outcome === "approval" ? "warning" : skip ? "muted" : outcome} />
          {check.url ? <button className="check-link" onClick={() => links.external(check.url!)}>{label}<ExternalLink /></button> : label}
          <span className="push muted">{outcome === "approval" ? "Needs approval" : (result ?? "").replaceAll("-", " ")}</span>
        </div>;
      })}
      {all && checkRuns.length === 0 && <div className="muted">Check details unavailable</div>}
      {checkRunsTruncated && <button className="text-link" onClick={links.github}>More checks on GitHub</button>}
    </div>
    <div className="check-actions">
      {fix && <button className="control" onClick={fix.run}>{fix.label}</button>}
      {!!total && !seeded && <button className="control" aria-expanded={all} onClick={() => expand(!all)}>
        {all ? "Show less" : "All " + total + (total === 1 ? " check" : " checks")} <ChevronDown />
      </button>}
    </div>
  </section>;
}

export function Requirements({ target, detail, login, actions, writable, links, seeded }: Props) {
  const grants = useView()?.commands;
  const rows = readiness(detail, login).rows;
  const approvals = detail.commit.checks.items.filter(c => checkTone(c) === "approval");
  // A task's button waits for where the task goes, as the window's does.
  const work = useWork(target);
  const fix = !seeded && work && rows.some(r => r.task === "checks") && grants?.includes("pr.task") && writable && !actions.busy ?
    { label: taskButton("checks", work), run: () => void actions.runAsked("checks", () => view.invoke("pr.task", { ...target, kind: "checks" }, { ask: true })) } : undefined;
  return <div className="requirements">
    <Runs detail={detail} links={links} fix={fix} seeded={seeded} />
    {rows.filter(row => row.check !== "rollup").map(row => {
      const approval = row.check === "approval";
      const request = row.requested;
      const Mark = request ? Eye : approval ? ShieldAlert : row.tone === "success" ? CircleCheck :
        row.tone === "error" ? CircleX : row.tone === "warning" ? CircleAlert : CircleDashed;
      const kind = row.task;
      const text = approval ? approvals.length + (approvals.length === 1 ? " workflow" : " workflows") + " waiting for approval" :
        request ? "Your review is requested" : row.text;
      const note = approval ? "A maintainer has to approve the run before it starts." : request ?
        (detail.pullRequest.author?.login || "The author") + " asked for your review" : row.detail;
      return <section key={row.text} className="requirement">
        <Mark className={row.tone} />
        <div className="condition"><strong>{text}</strong>{note && <p className="muted">{note}</p>}</div>
        {!seeded && row.link && grants?.includes("url.open") && <button className="control" disabled={!!actions.busy}
          onClick={() => links.external(row.link!)}>Approve on GitHub <ExternalLink /></button>}
        {!seeded && kind && work && grants?.includes("pr.task") && <button className="control" disabled={!!actions.busy || !writable}
          onClick={() => void actions.runAsked(kind, () => view.invoke("pr.task", { ...target, kind }, { ask: true }))}>
          {taskButton(kind, work)}
        </button>}
      </section>;
    })}
  </div>;
}
