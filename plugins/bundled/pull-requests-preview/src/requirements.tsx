import { useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, ExternalLink, Eye, ShieldAlert } from "@cf/icons";
import { view, useView } from "@cf/view";
import type { Detail } from "./data.js";
import type { Links } from "./discussion.js";
import type { EditorProps } from "./compose.js";
import { checkSummary, checkTone, readiness, taskLabels } from "./readiness.js";

type Props = Omit<EditorProps, "close"> & { links: Links };

function Runs({ detail, links, fix }: { detail: Detail; links: Links; fix?: () => void }) {
  const [all, expand] = useState(false);
  const { checkRuns, checkRunsTruncated } = detail.commit;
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
        const result = outcome === "pending" ? check.status.replace("CHECK_STATUS_", "") : check.conclusion.replace("CHECK_CONCLUSION_", "");
        return <div key={i} className="check">
          <Mark className={outcome === "pending" || outcome === "approval" ? "warning" : skip ? "muted" : outcome} />
          {check.url ? <button className="check-link" onClick={() => links.external(check.url)}>{label}<ExternalLink /></button> : label}
          <span className="push muted">{outcome === "approval" ? "Needs approval" : result.toLowerCase().replaceAll("_", " ")}</span>
        </div>;
      })}
      {all && checkRuns.length === 0 && <div className="muted">Check details unavailable</div>}
      {checkRunsTruncated && <button className="text-link" onClick={links.github}>More checks on GitHub</button>}
    </div>
    <div className="check-actions">
      {fix && <button className="control" onClick={fix}>Fix in new thread</button>}
      {!!total && <button className="control" aria-expanded={all} onClick={() => expand(!all)}>
        {all ? "Show less" : "All " + total + (total === 1 ? " check" : " checks")} <ChevronDown />
      </button>}
    </div>
  </section>;
}

export function Requirements({ target, detail, login, actions, writable, links }: Props) {
  const grants = useView()?.commands;
  const rows = readiness(detail, login).rows;
  const approvals = detail.commit.checkRuns.filter(c => checkTone(c) === "approval");
  const fix = rows.some(r => r.task === "checks") && grants?.includes("pr.thread.task") && writable && !actions.busy;
  return <div className="requirements">
    <Runs detail={detail} links={links} fix={fix ? () => void actions.run("checks", () => view.invoke("pr.thread.task", { ...target, kind: "checks" })) : undefined} />
    {rows.filter(row => row.check !== "rollup").map(row => {
      const approval = row.check === "approval";
      const request = row.requested;
      const Mark = request ? Eye : approval ? ShieldAlert : row.tone === "success" ? CircleCheck :
        row.tone === "error" ? CircleX : row.tone === "warning" ? CircleAlert : CircleDashed;
      const kind = row.task;
      const text = approval ? approvals.length + (approvals.length === 1 ? " workflow" : " workflows") + " waiting for approval" :
        request ? "Your review is requested" : row.text;
      const note = approval ? "A maintainer has to approve the run before it starts." : request ?
        (detail.summary.author || "The author") + " asked for your review" : row.detail;
      return <section key={row.text} className="requirement">
        <Mark className={row.tone} />
        <div className="condition"><strong>{text}</strong>{note && <p className="muted">{note}</p>}</div>
        {row.link && grants?.includes("pr.link.open") && <button className="control" disabled={!!actions.busy}
          onClick={() => links.external(row.link!)}>Approve on GitHub <ExternalLink /></button>}
        {kind && grants?.includes("pr.thread.task") && <button className="control" disabled={!!actions.busy || !writable}
          onClick={() => void actions.run(kind, () => view.invoke("pr.thread.task", { ...target, kind }))}>
          {taskLabels[kind]} in new thread
        </button>}
      </section>;
    })}
  </div>;
}
