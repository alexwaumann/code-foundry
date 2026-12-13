import { Image as ImageIcon } from "lucide-react";
import type { CitationRegion } from "@/lib/citation";
import { useAttachment } from "@/stores/attachments";

/** A crop never participates in line layout beyond the existing chip height. */
export function CitationPreview({ region, size }: { region: CitationRegion; size: "chip" | "review" | "large" }) {
  const { url, loading } = useAttachment(region.stagedPath ?? "");
  if (!url) {
    if (size === "large") return <p className="text-caption text-cf-text-muted">{loading ? "Loading preview…" : "Preview unavailable"}</p>;
    return <ImageIcon className="size-3.5 shrink-0 text-cf-warning-text" aria-hidden />;
  }
  const classes = {
    chip: "h-3 w-4 shrink-0 rounded-sm object-cover",
    review: "h-9 w-14 shrink-0 rounded-md bg-cf-control-hover object-contain",
    large: "mb-2 max-h-40 w-full rounded-md bg-cf-control-hover object-contain",
  };
  return <img className={classes[size]} src={url} alt="" draggable={false} data-cite-preview={size} />;
}
