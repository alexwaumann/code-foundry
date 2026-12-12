import { useState } from "react";
import type { GetDashboardResponse } from "@cf/view";
import { chartMonths } from "./dashboard.js";

const metrics = ["merged", "commits"] as const;
const labels = { merged: "Merged PRs", commits: "Commits" };

export function Charts({ data, now }: { data: GetDashboardResponse; now: number }) {
  const months = chartMonths(data, now);
  const [hover, setHover] = useState("");
  const [focus, setFocus] = useState("");
  const [stop, setStop] = useState("");
  if (!months.length) return null;
  const selected = months.find(m => m.month === (hover || focus));
  const last = months.at(-1)!;
  return <section className="charts" aria-label="GitHub activity">
    {metrics.map(metric => {
      const peak = Math.max(1, ...months.map(m => m[metric]));
      const total = months.reduce((sum, m) => sum + m[metric], 0);
      return <div key={metric} className={"chart " + metric}>
        <div className="chart-total">
          <div className="text-label">{labels[metric]}</div>
          <strong className="text-display-sm">{total.toLocaleString()}</strong>
        </div>
        <div className="spark" role="group" aria-label={labels[metric]} onPointerLeave={() => setHover("")}>
          {months.map((m, i) => <button key={m.month} type="button"
            tabIndex={m === (months.find(month => month.month === stop) ?? last) ? 0 : -1}
            className={(m === selected ? "selected " : "") + (m.partial ? "partial" : "")}
            aria-label={m.full + (m.partial ? " so far" : "") + ", " + m.merged + " merged PRs, " + m.commits + " commits"}
            onPointerEnter={() => setHover(m.month)} onBlur={() => setFocus("")}
            onFocus={() => { setHover(""); setFocus(m.month); setStop(m.month); }}
            onClick={e => { e.currentTarget.focus(); setFocus(m.month); }}
            onKeyDown={e => {
              const el = e.currentTarget;
              const adjacent = e.key === "ArrowLeft" ? el.previousElementSibling : e.key === "ArrowRight" ? el.nextElementSibling : null;
              if (adjacent instanceof HTMLButtonElement) { e.preventDefault(); adjacent.focus(); }
              if (e.key === "Escape" && (hover || focus)) { e.preventDefault(); setHover(""); setFocus(""); }
            }}>
            <span className="bar"><span style={{ height: 100 * m[metric] / peak + "%" }} /></span>
            <span>{m.label}</span>
            {(m === selected || i === months.length - 1 || (i === months.length - 2 && last.partial)) &&
              <span className="point">{m[metric].toLocaleString()}</span>}
          </button>)}
        </div>
      </div>;
    })}
    <div className="period muted text-caption" role="status">
      {selected ? <><strong>{selected.full}{selected.partial ? " so far" : ""}</strong>
        <span>{selected.merged.toLocaleString()} merged PRs · {selected.commits.toLocaleString()} commits</span></>
        : <><span>{months[0]!.full}{months.length > 1 && " – " + last.full}</span>
          {last.partial && <span>Current month in progress</span>}</>}
    </div>
  </section>;
}
