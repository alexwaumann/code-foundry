import { createElement, useState } from "react";
import { Activity, CalendarDays, ChartColumn, FileCode, FileText, Images, LayoutDashboard, ListChecks, Maximize2, PanelRight, PanelsTopLeft, Table2, type LucideIcon } from "lucide-react";
import type { ArtifactKindView, ThreadItemView } from "@/api/thread";
import { Tip } from "@/components/ui/tooltip";
import { inlinePage } from "@/lib/inlinePage";
import { tildify } from "@/lib/path";

const icons = new Map<string, LucideIcon>([
  ["activity", Activity], ["calendar", CalendarDays], ["chart", ChartColumn],
  ["checklist", ListChecks], ["code", FileCode], ["dashboard", LayoutDashboard],
  ["document", FileText], ["table", Table2],
]);

type PageItem = Extract<ThreadItemView, { kind: "html" }>;

/** What a card says it is, its icon unless it names one, and where Open leads: over the conversation, or a tab. */
const kinds: Readonly<Record<ArtifactKindView, { icon: LucideIcon; open: LucideIcon }>> = {
  page: { icon: PanelsTopLeft, open: Maximize2 },
  document: { icon: FileText, open: PanelRight },
  images: { icon: Images, open: PanelRight },
};

function kindLabel(item: PageItem): string {
  if (item.artifactKind === "document") return "Document";
  if (item.artifactKind === "images") return item.imageCount === 1 ? "1 image" : `${String(item.imageCount ?? 0)} images`;
  return "Page";
}

/** Static presentation only. No preview grant, page execution or network load. */
export function PageCard({ item, onOpen }: { item: PageItem; onOpen: () => void }) {
  const page = inlinePage(item);
  const kind = kinds[item.artifactKind ?? "page"];
  const Icon = icons.get(item.icon ?? "") ?? kind.icon;
  const [failed, setFailed] = useState<string>();
  const thumbnail = item.thumbnail;
  return (
    <Tip label={tildify(page.abs)}>
      <button
        type="button"
        data-testid="thread-html-row"
        data-page={page.abs}
        data-region-item={item.id}
        className="my-1 flex w-full items-center gap-3 rounded-pane border border-cf-border px-3 py-3 text-left text-body text-cf-text hover:bg-cf-control-hover focus-visible:outline-2 focus-visible:outline-cf-accent"
        onClick={onOpen}
      >
        {thumbnail && thumbnail !== failed ? (
          <img alt="" className="h-11 w-18 shrink-0 rounded-lg border border-cf-border object-cover" src={`data:image/png;base64,${thumbnail}`} onError={() => { setFailed(thumbnail); }} />
        ) : (
          <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-cf-accent/10 text-link">
            {createElement(Icon, { className: "size-5", "aria-hidden": true })}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{page.title || page.name}</span>
          <span className="mt-0.5 block truncate text-caption text-cf-text-muted">{kindLabel(item)}{item.description && ` · ${item.description}`}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-body-sm font-medium">Open{createElement(kind.open, { className: "size-3.5", "aria-hidden": true })}</span>
      </button>
    </Tip>
  );
}
