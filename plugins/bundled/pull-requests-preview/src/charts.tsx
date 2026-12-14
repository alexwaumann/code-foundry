import { useState } from "react";
import type { GetDashboardResponse } from "@cf/view";
import { chartMonths, countScale } from "./dashboard.js";
import { useWidth } from "./width.js";

const metrics = ["merged", "commits"] as const;
const labels = { merged: "Merged PRs", commits: "Commits" };
type Metric = typeof metrics[number];
type Months = ReturnType<typeof chartMonths>;

function ActivityChart({ metric, months, active, point }: {
  metric: Metric; months: Months; active: string; point: (month: string) => void;
}) {
  const [ref, width] = useWidth();
  const [stop, setStop] = useState("");
  const last = months.at(-1)!;
  const { ticks, top } = countScale(Math.max(...months.map(m => m[metric])));
  const margin = Math.min(44, width * .13);
  const slot = (width - 2 * margin) / months.length;
  const y = (v: number) => 70 - 60 * v / top;
  const x = (i: number) => margin + slot * (i + .5);
  const points = months.map((m, i) => x(i) + "," + y(m[metric]));
  const solid = last.partial ? points.slice(0, -1) : points;
  const selected = months.find(m => m.month === active);
  return <div className={"chart " + metric}>
    <h2 className="text-label">{labels[metric]} <span className="muted text-body-sm">last six months</span></h2>
    <div className="plot" ref={ref} role="group" aria-label={labels[metric]} onPointerLeave={() => point("")}>
      <svg width={width} height={92} aria-hidden="true">
        {ticks.map(v => <g key={v}>
          <line x1={margin} x2={width - margin} y1={y(v)} y2={y(v)} stroke="var(--cf-divider)" />
          {(v === 0 || v === top) && <text textAnchor="end" x={margin - 8} y={y(v) + 4}>{v.toLocaleString()}</text>}
        </g>)}
        <polygon points={points.join(" ") + " " + x(months.length - 1) + ",70 " + x(0) + ",70"} fill="currentColor" opacity=".1" />
        <polyline points={solid.join(" ")} fill="none" stroke="currentColor" strokeWidth={2} />
        {last.partial && points.length > 1 && <polyline points={points.slice(-2).join(" ")} stroke="currentColor" strokeWidth={2} strokeDasharray="3 4" strokeLinecap="round" />}
        {months.map((m, i) => <g key={m.month}>
          <circle cx={x(i)} cy={y(m[metric])} r={m === selected ? 5 : 4} strokeWidth={2}
            fill={m.partial ? "var(--cf-surface)" : "currentColor"} stroke={m.partial ? "currentColor" : "var(--cf-surface)"} />
          {(m === last || (last.partial && i === months.length - 2 && slot > 38)) &&
            <text className="value" x={x(i) + 10} y={y(m[metric]) + 4}>{m[metric].toLocaleString()}</text>}
          {(slot > 32 || (months.length - i) % 2 === 1) &&
            <text x={x(i)} y={86} textAnchor="middle">{m.label.toUpperCase()}{m.partial && " ·"}</text>}
        </g>)}
      </svg>
      {months.map((m, i) => <button key={m.month} type="button" style={{ left: margin + slot * i, width: slot }}
        tabIndex={m === (months.find(month => month.month === stop) ?? last) ? 0 : -1}
        className={m === selected ? "selected" : ""}
        aria-label={m.full + (m.partial ? " so far" : "") + ", " + m.merged + " merged PRs, " + m.commits + " commits"}
        onPointerEnter={() => point(m.month)} onBlur={() => point("")}
        onFocus={() => { point(m.month); setStop(m.month); }}
        onClick={e => { e.currentTarget.focus(); point(m.month); }}
        onKeyDown={e => {
          const el = e.currentTarget;
          const adjacent = e.key === "ArrowLeft" ? el.previousElementSibling : e.key === "ArrowRight" ? el.nextElementSibling : null;
          if (adjacent instanceof HTMLButtonElement) { e.preventDefault(); adjacent.focus(); }
          if (e.key === "Escape" && active) { e.preventDefault(); point(""); }
        }}>
        {m === selected && <span className="chart-tip text-caption" style={i >= months.length / 2 ? { right: 0 } : { left: 0 }}>
          <strong>{m.full}{m.partial && " so far"}</strong>
          <span>{m.merged.toLocaleString()} merged PRs</span><span>{m.commits.toLocaleString()} commits</span>
        </span>}
      </button>)}
    </div>
  </div>;
}

export function Charts({ data, now }: { data: GetDashboardResponse; now: number }) {
  const months = chartMonths(data, now);
  const [active, point] = useState("");
  return months.length ? <section className="charts" aria-label="GitHub activity">
    {metrics.map(metric => <ActivityChart key={metric} metric={metric} months={months} active={active} point={point} />)}
  </section> : null;
}
