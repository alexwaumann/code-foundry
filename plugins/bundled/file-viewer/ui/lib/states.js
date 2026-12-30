import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Info } from "@cf/icons";
/** A tab with nothing to draw: what is the matter, and what can be done. */
export function State({ icon: Icon, title, detail, children }) {
    return _jsxs("div", { className: "state", role: "status", children: [_jsx(Icon, {}), _jsx("h2", { className: "text-subheading", children: title }), detail && _jsx("p", { className: "text-caption", children: detail }), children] });
}
/** A line over the body: what holds while it shows. What an action did, or why it could not, is a toast (useAct.ts). */
export function Notice({ children }) {
    return _jsxs("div", { className: "notice text-caption-sm", children: [_jsx(Info, {}), children] });
}
