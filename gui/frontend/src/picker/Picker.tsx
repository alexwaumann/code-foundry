/**
 * The picker of recent dictations (docs/notes/dictation-recent.md): a search over the last 20,
 * the list by day, and the whole text beside it. The keyboard stays in the search. It draws the
 * panel and its shadow on a clear page, which is what the host's window is (gui/picker.go).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AudioLines, SearchIcon } from "lucide-react";
import { closePicker, copyDictation, pasteDictation, pickerDrawn, type PickerData, type RecentDictation } from "@/api/picker";
import { Kbd } from "@/components/ui/kbd";
import { formatChord } from "@/keys/chord";
import { useNow } from "@/lib/clock";
import { imeKeyDown } from "@/lib/ime";
import { cn } from "@/lib/utils";
import { byDay, dictationDetail, dictationTime, searchDictations, step } from "./model";

/** How long the footer says that a dictation was copied. */
const COPIED_MS = 1_500;

const optionId = (id: number) => `dictation-${String(id)}`;

function Row({ item, now, selected, onSelect }: { item: RecentDictation; now: number; selected: boolean; onSelect: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={ref}
      id={optionId(item.id)}
      role="option"
      aria-selected={selected}
      className={cn("scroll-my-7 rounded-sm px-2 py-1.5", selected ? "bg-cf-control-hover text-cf-text" : "hover:bg-cf-control-hover/50")}
      onClick={onSelect}
      onDoubleClick={() => {
        pasteDictation(item.id);
      }}
    >
      <div className="truncate text-label">{item.text.replace(/\s+/g, " ")}</div>
      <div className="truncate text-caption">
        {item.app && `${item.app} · `}
        {dictationTime(item.atMs, now)}
      </div>
    </div>
  );
}

function Hint({ keys, label, onClick }: { keys: string; label: string; onClick?: () => void }) {
  const body = (
    <>
      <Kbd size="sm">{keys}</Kbd>
      {label}
    </>
  );
  if (!onClick) return <span className="flex items-center gap-1.5 text-caption">{body}</span>;
  return (
    <button type="button" tabIndex={-1} className="flex items-center gap-1.5 rounded-sm text-caption hover:text-cf-text" onClick={onClick}>
      {body}
    </button>
  );
}

function Empty({ heading, children }: { heading: string; children: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-10 text-center">
      <AudioLines className="mb-2 size-6 text-cf-text-muted" aria-hidden />
      <p className="text-heading">{heading}</p>
      <p className="max-w-80 text-caption">{children}</p>
    </div>
  );
}

/** One opening of the picker; the next one starts over (Picker's key). */
function Round({ data }: { data: PickerData }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // The chord that opened this may still be held, and must not write in the search.
  const fresh = useRef(false);
  const now = useNow(30_000);

  const found = searchDictations(data.items, query);
  // The pick stays through a search as long as it is found, and is the newest otherwise.
  const selected = found.find((d) => d.id === picked) ?? found[0];
  const { round } = data;

  useLayoutEffect(() => {
    input.current?.focus();
    pickerDrawn(round);
  }, [round]);

  useEffect(() => {
    if (copied === null) return;
    const t = setTimeout(() => {
      setCopied(null);
    }, COPIED_MS);
    return () => {
      clearTimeout(t);
    };
  }, [copied]);

  const paste = () => {
    if (selected) pasteDictation(selected.id);
  };
  const copy = () => {
    if (!selected) return;
    const { id } = selected;
    void copyDictation(id).then((ok) => {
      if (ok) setCopied(id);
    });
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.repeat && !fresh.current) {
      e.preventDefault();
      return;
    }
    fresh.current = true;
    if (imeKeyDown(e)) return;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (e.key === "Escape") closePicker();
    else if (e.key === "Enter" && plain) paste();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!plain) return;
      setPicked(step(found, selected?.id ?? null, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "c" && e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey) {
      // A part of the text that the user selected is what they want to copy.
      const field = input.current;
      const some = !window.getSelection()?.isCollapsed || (field !== null && field === document.activeElement && field.selectionStart !== field.selectionEnd);
      if (some) return;
      copy();
    } else {
      // Typing searches, wherever a click has left the keyboard.
      if (plain && e.key.length === 1) input.current?.focus();
      return;
    }
    e.preventDefault();
  };
  const key = useRef(onKey);
  useLayoutEffect(() => {
    key.current = onKey;
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      key.current(e);
    };
    window.addEventListener("keydown", listen);
    return () => {
      window.removeEventListener("keydown", listen);
    };
  }, []);

  return (
    <div role="dialog" aria-label="Recent dictations" className="flex size-full flex-col overflow-hidden rounded-pane border bg-cf-surface-overlay text-cf-text shadow-2xl">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <SearchIcon className="size-4 shrink-0 opacity-50" aria-hidden />
        <input
          ref={input}
          role="combobox"
          aria-expanded
          aria-controls="dictations"
          aria-activedescendant={selected && optionId(selected.id)}
          aria-label="Search dictations"
          className="h-10 min-w-0 flex-1 bg-transparent text-body outline-hidden placeholder:text-cf-placeholder"
          placeholder="Search dictations"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        {data.chord && <Kbd>{formatChord(data.chord)}</Kbd>}
      </div>
      {data.items.length === 0 ? (
        <Empty heading="Nothing dictated yet">What you dictate waits here, in any app, until you quit Code Foundry. The last 20 are kept, and never on disk.</Empty>
      ) : !selected ? (
        <Empty heading="No match">{`None of the last ${String(data.items.length)} dictations has “${query.trim()}”.`}</Empty>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <div
            id="dictations"
            role="listbox"
            aria-label="Recent dictations"
            className="min-h-0 overflow-y-auto border-r px-1.5 pb-1.5"
            onMouseDown={(e) => {
              e.preventDefault(); // the keyboard stays in the search
            }}
          >
            {byDay(found, now).map((g) => (
              <div key={g.heading} role="group" aria-label={g.heading}>
                <div className="sticky top-0 bg-cf-surface-overlay px-2 pt-2 pb-1 text-overline">{g.heading}</div>
                {g.items.map((d) => (
                  <Row
                    key={d.id}
                    item={d}
                    now={now}
                    selected={d.id === selected.id}
                    onSelect={() => {
                      setPicked(d.id);
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="flex min-h-0 flex-col" data-testid="dictation-detail">
            <div key={selected.id} className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-body break-words whitespace-pre-wrap select-text">
              {selected.text}
            </div>
            <div className="shrink-0 px-4 pt-1 pb-3 text-caption">{dictationDetail(selected)}</div>
          </div>
        </div>
      )}
      <div className="flex h-9 shrink-0 items-center gap-4 border-t px-3">
        {selected && (
          <>
            <Hint keys="↑↓" label="choose" />
            <Hint keys="↩" label="paste" onClick={paste} />
            <Hint keys="⌘C" label={copied === selected.id ? "copied" : "copy"} onClick={copy} />
          </>
        )}
        <Hint keys="esc" label="close" onClick={closePicker} />
        <span role="status" className="sr-only">
          {copied === null ? "" : "Copied"}
        </span>
      </div>
    </div>
  );
}

/** Null is the picker hidden: it holds no words then. */
export function Picker({ data }: { data: PickerData | null }) {
  if (!data) return null;
  return (
    // p-10 is the host's pickerMargin. A click on it is a click beside the panel.
    <div
      className="h-full p-10"
      data-testid="picker-margin"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePicker();
      }}
    >
      <Round key={data.round} data={data} />
    </div>
  );
}
