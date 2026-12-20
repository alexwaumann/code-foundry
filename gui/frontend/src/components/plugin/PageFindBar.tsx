import { useEffect, useRef } from "react";
import { FindBarView, type FindBarCommands } from "@/components/find/FindBarView";
import { fileCountLabel } from "@/lib/fileFind";
import { finishPageFind, pageFindFocused, setPageFindQuery, stepPageFind, usePageFindStore } from "@/stores/pageFind";

const COMMANDS: FindBarCommands = { find: "page.find", next: "page.find.next", previous: "page.find.previous" };

/** The page's find bar: a band above it. The page has the rest of the tab. */
export function PageFindBar({ id, query }: { id: string; query: string }) {
  const focusSeq = usePageFindStore((s) => s.byPage[id]?.focusSeq ?? 0);
  const found = usePageFindStore((s) => s.byPage[id]?.found);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (usePageFindStore.getState().byPage[id]?.focusedSeq === focusSeq) return;
    pageFindFocused(id, focusSeq);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [id, focusSeq]);
  return (
    <FindBarView
      docked
      className="w-full"
      label="Find in page"
      testId="page-find"
      query={query}
      count={found?.answered ? fileCountLabel(query, found.index, found.total, found.capped) : ""}
      canStep={!!found && found.total > 0}
      commands={COMMANDS}
      inputRef={inputRef}
      onQuery={(q) => { setPageFindQuery(id, q); }}
      onStep={(dir) => { stepPageFind(id, dir); }}
      onClose={() => { finishPageFind(id); }}
    />
  );
}
