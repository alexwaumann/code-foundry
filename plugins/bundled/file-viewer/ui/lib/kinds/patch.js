import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { RadioGroup, RadioGroupChoice } from "@cf/ui";
import { Diff, useSharedPreference } from "@cf/view";
import { patchCounts } from "../patch.js";
import { plural } from "../table.js";
import { endsIn } from "./kind.js";
/** A patch as the app draws a diff: a section for each file, in one column or side by side. */
function Changes({ file, content, wrap }) {
    const [split] = useSharedPreference("split", false);
    return _jsx(Diff, { className: "code", name: file.path, patch: content.text, split: split, wrap: wrap });
}
/** Unified or Split, one choice for every patch. */
function Columns() {
    const [split, setSplit] = useSharedPreference("split", false);
    return _jsxs(RadioGroup, { variant: "segmented", size: "sm", "aria-label": "Columns", value: split ? "split" : "unified", onValueChange: (v) => setSplit(v === "split"), children: [_jsx(RadioGroupChoice, { value: "unified", children: "Unified" }), _jsx(RadioGroupChoice, { value: "split", children: "Split" })] });
}
export const patch = {
    id: "patch", look: "Diff", read: "text", shows: endsIn("patch", "diff"), wraps: true, fills: true, Body: Changes, Controls: Columns,
    meta: ({ text }) => {
        const { files, added, deleted } = patchCounts(text);
        return files ? `${plural(files, "file")} · +${added.toLocaleString("en-US")} −${deleted.toLocaleString("en-US")}` : "";
    },
};
