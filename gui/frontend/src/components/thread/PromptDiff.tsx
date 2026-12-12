import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ThreadRequestView } from "@/api/thread";
import { diffStats, toolDiff, toolDiffFiles } from "@/lib/toolSummary";
import { ToolDiffView } from "./ToolDiffView";

/** Show the change and its +/− summary upfront in the request and its hover preview. */
export function PromptDiff({ r, cwd }: { r: Pick<ThreadRequestView, "toolName" | "inputJson">; cwd: string }) {
  const diff = useMemo(() => toolDiff({ name: r.toolName, inputJson: r.inputJson, resultJson: "" }), [r.toolName, r.inputJson]);
  const stats = useMemo(() => (diff ? diffStats(toolDiffFiles(diff)) : null), [diff]);
  const [open, setOpen] = useState(true);
  if (!diff || !stats) return null;
  const { added, removed } = stats;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="pdiff" data-testid="thread-permission-diff">
      <button
        type="button"
        className="pdiff-t"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Chevron aria-hidden />
        {open ? "Hide the change" : "Show the change"}
        <span className="n add">+{added}</span>
        {removed > 0 && <span className="n del">−{removed}</span>}
      </button>
      {open && (
        <div className="pdiff-body">
          <ToolDiffView diff={diff} cwd={cwd} />
        </div>
      )}
    </div>
  );
}
