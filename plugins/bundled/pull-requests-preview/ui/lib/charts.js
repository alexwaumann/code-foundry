import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState } from "react";
import { chartMonths } from "./dashboard.js";
const metrics = ["merged", "commits"];
const labels = { merged: "Merged PRs", commits: "Commits" };
export function Charts({ data, now }) {
    const months = chartMonths(data, now);
    const [hover, setHover] = useState("");
    const [focus, setFocus] = useState("");
    const [stop, setStop] = useState("");
    if (!months.length)
        return null;
    const selected = months.find(m => m.month === (hover || focus));
    const last = months.at(-1);
    return _jsxs("section", { className: "charts", "aria-label": "GitHub activity", children: [metrics.map(metric => {
                const peak = Math.max(1, ...months.map(m => m[metric]));
                const total = months.reduce((sum, m) => sum + m[metric], 0);
                return _jsxs("div", { className: "chart " + metric, children: [_jsxs("div", { className: "chart-total", children: [_jsx("div", { className: "text-label", children: labels[metric] }), _jsx("strong", { className: "text-display-sm", children: total.toLocaleString() })] }), _jsx("div", { className: "spark", role: "group", "aria-label": labels[metric], onPointerLeave: () => setHover(""), children: months.map((m, i) => _jsxs("button", { type: "button", tabIndex: m === (months.find(month => month.month === stop) ?? last) ? 0 : -1, className: (m === selected ? "selected " : "") + (m.partial ? "partial" : ""), "aria-label": m.full + (m.partial ? " so far" : "") + ", " + m.merged + " merged PRs, " + m.commits + " commits", onPointerEnter: () => setHover(m.month), onBlur: () => setFocus(""), onFocus: () => { setHover(""); setFocus(m.month); setStop(m.month); }, onClick: e => { e.currentTarget.focus(); setFocus(m.month); }, onKeyDown: e => {
                                    const el = e.currentTarget;
                                    const adjacent = e.key === "ArrowLeft" ? el.previousElementSibling : e.key === "ArrowRight" ? el.nextElementSibling : null;
                                    if (adjacent instanceof HTMLButtonElement) {
                                        e.preventDefault();
                                        adjacent.focus();
                                    }
                                    if (e.key === "Escape" && (hover || focus)) {
                                        e.preventDefault();
                                        setHover("");
                                        setFocus("");
                                    }
                                }, children: [_jsx("span", { className: "bar", children: _jsx("span", { style: { height: 100 * m[metric] / peak + "%" } }) }), _jsx("span", { children: m.label }), (m === selected || i === months.length - 1 || (i === months.length - 2 && last.partial)) &&
                                        _jsx("span", { className: "point", children: m[metric].toLocaleString() })] }, m.month)) })] }, metric);
            }), _jsx("div", { className: "period muted text-caption", role: "status", children: selected ? _jsxs(_Fragment, { children: [_jsxs("strong", { children: [selected.full, selected.partial ? " so far" : ""] }), _jsxs("span", { children: [selected.merged.toLocaleString(), " merged PRs \u00B7 ", selected.commits.toLocaleString(), " commits"] })] })
                    : _jsxs(_Fragment, { children: [_jsxs("span", { children: [months[0].full, months.length > 1 && " – " + last.full] }), last.partial && _jsx("span", { children: "Current month in progress" })] }) })] });
}
