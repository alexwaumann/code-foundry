import { useRef, type ReactNode } from "react";
import { edgeMask } from "@/components/sidebar/rail/railLook";
import { useEdges } from "@/components/sidebar/shell/useEdges";

/**
 * A list of the card's rows at most `rows` rows of `rowPx` tall (Row.tsx's SUB_ROW_PX and
 * TALL_ROW_PX), then it scrolls (docs/notes/thread-info-list-caps.md). The cap is a height, not a count: a taller row (a
 * pull request naming its project) shows less of the next one. No scrollbar, as the rail's
 * groups: the edge that has more to scroll to fades out over 20px (railLook edgeMask), the
 * bottom while more is below, the top while more is above. A list that fits neither scrolls
 * nor fades.
 *
 * The wheel is the browser's: no `overscroll-behavior`, so a wheel at the list's end chains
 * to the card and the conversation as anywhere else on the card
 * (docs/notes/thread-info-wheel-native.md). Tab to a row out of view scrolls it in natively;
 * the scroll padding keeps it clear of the faded edge.
 */
export function CappedList({ rows, rowPx, testId, children }: { rows: number; rowPx: number; testId: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { top, bottom, onScroll } = useEdges(ref, 0, content);
  const mask = edgeMask(top, bottom);
  return (
    <div
      ref={ref}
      className="shrink-0 scroll-py-5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={{ maxHeight: rows * rowPx, maskImage: mask, WebkitMaskImage: mask }}
      data-testid={testId}
      data-fade-top={top || undefined}
      data-fade-bottom={bottom || undefined}
      onScroll={onScroll}
    >
      <div ref={content} className="flex flex-col">
        {children}
      </div>
    </div>
  );
}
