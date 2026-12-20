import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Info, X } from "@cf/icons";
import { IconButton } from "./buttons.js";
/** A tab with nothing to draw: what is the matter, and what can be done. */
export function State({ icon: Icon, title, detail, children }) {
    return _jsxs("div", { className: "state", role: "status", children: [_jsx(Icon, {}), _jsx("h2", { className: "text-subheading", children: title }), detail && _jsx("p", { className: "text-caption", children: detail }), children] });
}
/** A line over the body. With `onDismiss` the reader can take it away: nothing else ends what it says. */
export function Notice({ children, onDismiss }) {
    return _jsxs("div", { className: "notice text-caption-sm", children: [_jsx(Info, {}), children, onDismiss && _jsx(IconButton, { icon: X, label: "Dismiss", onClick: onDismiss })] });
}
