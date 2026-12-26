import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from "react";
import { chartMonths, countScale } from "./dashboard.js";
import { useWidth } from "./width.js";
const metrics = ["merged", "commits"];
const labels = { merged: "Merged PRs", commits: "Commits" };
function ActivityChart({ metric, months, active, point }) {
    const [ref, width] = useWidth();
    const [stop, setStop] = useState("");
    const last = months.at(-1);
    const { ticks, top } = countScale(Math.max(...months.map(m => m[metric])));
    const margin = Math.min(44, width * .13);
    const slot = (width - 2 * margin) / months.length;
    const y = (v) => 70 - 60 * v / top;
    const x = (i) => margin + slot * (i + .5);
    const points = months.map((m, i) => x(i) + "," + y(m[metric]));
    const solid = last.partial ? points.slice(0, -1) : points;
    const selected = months.find(m => m.month === active);
    return _jsxs("div", { className: "chart " + metric, children: [_jsxs("h2", { className: "text-label", children: [labels[metric], " ", _jsx("span", { className: "muted text-body-sm", children: "last six months" })] }), _jsxs("div", { className: "plot", ref: ref, role: "group", "aria-label": labels[metric], onPointerLeave: () => point(""), children: [_jsxs("svg", { width: width, height: 92, "aria-hidden": "true", children: [ticks.map(v => _jsxs("g", { children: [_jsx("line", { x1: margin, x2: width - margin, y1: y(v), y2: y(v), stroke: "var(--cf-divider)" }), (v === 0 || v === top) && _jsx("text", { textAnchor: "end", x: margin - 8, y: y(v) + 4, children: v.toLocaleString() })] }, v)), _jsx("polygon", { points: points.join(" ") + " " + x(months.length - 1) + ",70 " + x(0) + ",70", fill: "currentColor", opacity: ".1" }), _jsx("polyline", { points: solid.join(" "), fill: "none", stroke: "currentColor", strokeWidth: 2 }), last.partial && points.length > 1 && _jsx("polyline", { points: points.slice(-2).join(" "), stroke: "currentColor", strokeWidth: 2, strokeDasharray: "3 4", strokeLinecap: "round" }), months.map((m, i) => _jsxs("g", { children: [_jsx("circle", { cx: x(i), cy: y(m[metric]), r: m === selected ? 5 : 4, strokeWidth: 2, fill: m.partial ? "var(--cf-surface)" : "currentColor", stroke: m.partial ? "currentColor" : "var(--cf-surface)" }), (m === last || (last.partial && i === months.length - 2 && slot > 38)) &&
                                        _jsx("text", { className: "value", x: x(i) + 10, y: y(m[metric]) + 4, children: m[metric].toLocaleString() }), (slot > 32 || (months.length - i) % 2 === 1) &&
                                        _jsxs("text", { x: x(i), y: 86, textAnchor: "middle", children: [m.label.toUpperCase(), m.partial && " ·"] })] }, m.month))] }), months.map((m, i) => _jsx("button", { type: "button", style: { left: margin + slot * i, width: slot }, tabIndex: m === (months.find(month => month.month === stop) ?? last) ? 0 : -1, className: m === selected ? "selected" : "", "aria-label": m.full + (m.partial ? " so far" : "") + ", " + m.merged + " merged PRs, " + m.commits + " commits", onPointerEnter: () => point(m.month), onBlur: () => point(""), onFocus: () => { point(m.month); setStop(m.month); }, onClick: e => { e.currentTarget.focus(); point(m.month); }, onKeyDown: e => {
                            const el = e.currentTarget;
                            const adjacent = e.key === "ArrowLeft" ? el.previousElementSibling : e.key === "ArrowRight" ? el.nextElementSibling : null;
                            if (adjacent instanceof HTMLButtonElement) {
                                e.preventDefault();
                                adjacent.focus();
                            }
                            if (e.key === "Escape" && active) {
                                e.preventDefault();
                                point("");
                            }
                        }, children: m === selected && _jsxs("span", { className: "chart-tip text-caption", style: i >= months.length / 2 ? { right: 0 } : { left: 0 }, children: [_jsxs("strong", { children: [m.full, m.partial && " so far"] }), _jsxs("span", { children: [m.merged.toLocaleString(), " merged PRs"] }), _jsxs("span", { children: [m.commits.toLocaleString(), " commits"] })] }) }, m.month))] })] });
}
export function Charts({ data, now }) {
    const months = chartMonths(data, now);
    const [active, point] = useState("");
    return months.length ? _jsx("section", { className: "charts", "aria-label": "GitHub activity", children: metrics.map(metric => _jsx(ActivityChart, { metric: metric, months: months, active: active, point: point }, metric)) }) : null;
}
