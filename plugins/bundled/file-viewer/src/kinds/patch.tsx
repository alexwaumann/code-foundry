import { FileText } from "@cf/icons";
import { RadioGroup, RadioGroupChoice } from "@cf/ui";
import { Diff, useSharedPreference, useView, view, type DiffFile } from "@cf/view";
import { IconButton } from "../buttons.js";
import { patchCounts } from "../patch.js";
import { plural } from "../table.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** A patch as the app draws a diff: a section for each file, in one column or side by side. */
function Changes({ file, content, wrap, onProblem }: BodyProps) {
  const [split] = useSharedPreference("split", false);
  const checkout = useView()?.model.worktreePath;
  // Open file, as in the app: a file of the patch is looked for in the thread's checkout.
  const actions = (changed: DiffFile) => checkout && changed.path && changed.status !== "deleted"
    ? <IconButton icon={FileText} label="Open file" onClick={() => {
      onProblem("");
      void view.invoke("file.open", { path: `${checkout.replace(/\/$/, "")}/${changed.path}` }).then((result) => { if (!result.ok) onProblem(result.error); });
    }} />
    : null;
  return <Diff className="code" name={file.path} patch={content.text} split={split} wrap={wrap} actions={actions} />;
}

/** Unified or Split, one choice for every patch. */
function Columns() {
  const [split, setSplit] = useSharedPreference("split", false);
  return <RadioGroup variant="segmented" size="sm" aria-label="Columns" value={split ? "split" : "unified"} onValueChange={(v) => setSplit(v === "split")}>
    <RadioGroupChoice value="unified">Unified</RadioGroupChoice>
    <RadioGroupChoice value="split">Split</RadioGroupChoice>
  </RadioGroup>;
}

export const patch: Kind = {
  id: "patch", look: "Diff", read: "text", shows: endsIn("patch", "diff"), wraps: true, fills: true, Body: Changes, Controls: Columns,
  meta: ({ text }) => {
    const { files, added, deleted } = patchCounts(text);
    return files ? `${plural(files, "file")} · +${added.toLocaleString("en-US")} −${deleted.toLocaleString("en-US")}` : "";
  },
};
