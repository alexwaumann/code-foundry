import { pickThread, setPickRefused } from "@/stores/gotoPick";
import { gotoCandidatesNow } from "@/stores/gotoThread";
import { threadContext } from "@/stores/context";
import { pickRow, type PickKind } from "./kind";

/**
 * A thread, picked in Go to Thread as its other picks are (ranked as always, the space on screen's
 * first), with what the pick is for in its chip: Move Thread…, Add Project to Thread…. The one
 * picked is the command's context as with the thread in front.
 */
export const threadPick: PickKind = {
  placeholder: "Go to a thread…",
  inFront: (ctx) => ctx.activeThreadId !== "",
  context: threadContext,
  // Those Go to Thread lists: the threads of the sidebar, not archived ones.
  rows: () => gotoCandidatesNow().flatMap((c) => (c.archived ? [] : [pickRow(c.id, c.name || c.id, c.place)])),
  open: (o) => {
    const p = pickThread({ purpose: o.purpose, onPick: o.onPick });
    return {
      dim: (reasons) => {
        setPickRefused(p, reasons);
      },
    };
  },
};
