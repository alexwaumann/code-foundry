import { Ellipsis } from "@cf/icons";
import { Button, Popover, PopoverContent, PopoverTrigger, RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { useSharedPreference } from "@cf/view";
import type { Look } from "./fileView.js";

/** One choice for all diffs of this kind of tab. */
export function useLook(): Look {
  const [split, setSplit] = useSharedPreference("split", false);
  const [wrap, setWrap] = useSharedPreference("wrap", false);
  return { split, wrap, setSplit, setWrap };
}

export function Layout({ look: { split, setSplit } }: { look: Look }) {
  return <RadioGroup variant="segmented" size="sm" aria-label="Diff layout" value={split ? "split" : "unified"} onValueChange={(value) => setSplit(value === "split")}>
    <RadioGroupChoice value="unified">Unified</RadioGroupChoice>
    <RadioGroupChoice value="split">Split</RadioGroupChoice>
  </RadioGroup>;
}

/** The same where the bar has no room for it. */
export function LayoutMenu({ look }: { look: Look }) {
  return <Popover>
    <Tip label="Diff layout"><PopoverTrigger asChild><Button variant="ghost" size="icon-xs" className="icon" aria-label="Diff layout"><Ellipsis /></Button></PopoverTrigger></Tip>
    <PopoverContent align="end" className="layout-menu"><Layout look={look} /></PopoverContent>
  </Popover>;
}
