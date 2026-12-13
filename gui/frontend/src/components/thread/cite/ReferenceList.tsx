import { useEffect, useId, useRef, useState } from "react";
import { ArrowUp, ChevronDown, Quote, X } from "lucide-react";
import { CitationPreview } from "@/components/compose/CitationPreview";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { citationIds, removeCitation } from "@/lib/prompt";
import { requestFlash, useEditingCitation } from "@/stores/cite";
import { cancelComment } from "@/stores/citeComment";
import { getDraft, putCitation, updateDraft, useCitation } from "@/stores/compose";
import { useThreadStore } from "@/stores/thread";
import { previewSource } from "./regions";

interface Props {
  draftKey: string;
  threadId: string;
  disabled: boolean;
}

interface RowProps extends Props {
  id: string;
  number: number;
  pane: () => HTMLElement | null;
  close: () => void;
}

function Reference({ draftKey, threadId, disabled, id, number, pane, close }: RowProps) {
  const c = useCitation(draftKey, id);
  const editing = useEditingCitation(draftKey, id);
  const present = useThreadStore((s) => !!c && s.logs[threadId]?.byId[c.itemId] !== undefined);
  const source = present && c?.threadId === threadId;
  const owner = useId();
  const unmark = useRef<(() => void) | undefined>(undefined);
  const clear = () => {
    unmark.current?.();
    unmark.current = undefined;
  };
  useEffect(() => clear, []);
  return (
    <div
      className="flex items-center gap-2 border-b border-cf-border py-2 last:border-0"
      data-testid="citation-entry"
      onPointerEnter={() => {
        const root = pane();
        if (root && source) unmark.current = previewSource(root, threadId, owner, c);
      }}
      onPointerLeave={clear}
    >
      <span className="w-4 shrink-0 text-center text-caption text-cf-warning-text">{number}</span>
      {c?.region ? (
        <CitationPreview region={c.region} size="review" />
      ) : (
        <span className="flex h-9 w-14 shrink-0 items-center justify-center rounded-md bg-cf-control-hover">
          <Quote className="size-4 text-cf-warning-text" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-body-sm font-medium">{c?.text ?? "Missing citation"}</div>
        {c && (
          <input
            className="w-full rounded-sm bg-transparent text-body-sm text-cf-text-muted placeholder:text-cf-text-muted focus:text-cf-text"
            aria-label={`Note for reference ${String(number)}`}
            placeholder="Optional note"
            value={c.comment}
            disabled={disabled || editing}
            onChange={(e) => {
              putCitation(draftKey, { ...c, comment: e.currentTarget.value });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                close();
              }
            }}
          />
        )}
      </div>
      <Tip label={source ? "Go to source" : "Source unavailable"}>
        <button
          type="button"
          className="rounded-md p-1 text-cf-text-muted enabled:hover:bg-cf-control-hover disabled:opacity-50"
          disabled={!source}
          aria-label={`Show source ${String(number)}`}
          onClick={() => {
            if (source) {
              close();
              requestFlash(threadId, c);
            }
          }}
        >
          <ArrowUp className="size-4" />
        </button>
      </Tip>
      <Tip label="Remove reference">
        <button
          type="button"
          disabled={disabled}
          aria-label="Remove reference"
          className="rounded-md p-1 text-cf-text-muted hover:bg-cf-control-hover"
          onClick={() => {
            if (editing) cancelComment(draftKey);
            updateDraft(draftKey, { text: removeCitation(getDraft(draftKey).text, number - 1), error: null });
          }}
        >
          <X className="size-4" />
        </button>
      </Tip>
    </div>
  );
}

export function ReferenceList({ draftKey, threadId, disabled, text }: Props & { text: string }) {
  const [open, setOpen] = useState(false);
  const ids = citationIds(text);
  const button = useRef<HTMLButtonElement>(null);
  // Stay above the entire draft, including when the composer wraps or expands.
  const anchor = useRef({
    getBoundingClientRect: () => {
      const rect = button.current?.getBoundingClientRect();
      const card = button.current?.closest(".ccard")?.getBoundingClientRect();
      return DOMRect.fromRect({ x: rect?.left ?? 0, y: card?.top ?? rect?.top ?? 0 });
    },
  });
  if (!ids.length) {
    if (open) setOpen(false);
    return null;
  }
  const label = ids.length === 1 ? "reference" : "references";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor virtualRef={anchor} />
      <button
        ref={button}
        type="button"
        disabled={disabled}
        data-compose-stop
        data-testid="citation-list"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Review ${String(ids.length)} ${label}`}
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-caption text-cf-text-muted hover:bg-cf-control-hover aria-expanded:bg-cf-control-hover"
      >
        <Quote className="size-3.5 shrink-0 text-cf-warning-text" aria-hidden />
        <span>{ids.length}</span>
        <span className="hidden @xl/actions:inline">{label}</span>
        <ChevronDown className={open ? "size-3 shrink-0 rotate-180" : "size-3 shrink-0"} aria-hidden />
      </button>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        updatePositionStrategy="always"
        onInteractOutside={(e) => {
          if (e.target instanceof Node && button.current?.contains(e.target)) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
        }}
        className="max-h-[min(20rem,var(--radix-popover-content-available-height))] w-96 max-w-[var(--radix-popover-content-available-width)] overflow-y-auto p-2"
        aria-label="References"
      >
        {ids.map((id, i) => (
          <Reference
            key={`${id}-${String(i)}`}
            draftKey={draftKey}
            threadId={threadId}
            disabled={disabled}
            id={id}
            number={i + 1}
            pane={() => button.current?.closest<HTMLElement>("[data-cite-pane]") ?? null}
            close={() => {
              setOpen(false);
            }}
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}
