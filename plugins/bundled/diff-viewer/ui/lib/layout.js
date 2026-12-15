import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Ellipsis } from "@cf/icons";
import { Button, Popover, PopoverContent, PopoverTrigger, RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { useSharedPreference } from "@cf/view";
/** One choice for all diffs of this kind of tab. */
export function useLook() {
    const [split, setSplit] = useSharedPreference("split", false);
    const [wrap, setWrap] = useSharedPreference("wrap", false);
    return { split, wrap, setSplit, setWrap };
}
export function Layout({ look: { split, setSplit } }) {
    return _jsxs(RadioGroup, { variant: "segmented", size: "sm", "aria-label": "Diff layout", value: split ? "split" : "unified", onValueChange: (value) => setSplit(value === "split"), children: [_jsx(RadioGroupChoice, { value: "unified", children: "Unified" }), _jsx(RadioGroupChoice, { value: "split", children: "Split" })] });
}
/** The same where the bar has no room for it. */
export function LayoutMenu({ look }) {
    return _jsxs(Popover, { children: [_jsx(Tip, { label: "Diff layout", children: _jsx(PopoverTrigger, { asChild: true, children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": "Diff layout", children: _jsx(Ellipsis, {}) }) }) }), _jsx(PopoverContent, { align: "end", className: "layout-menu", children: _jsx(Layout, { look: look }) })] });
}
