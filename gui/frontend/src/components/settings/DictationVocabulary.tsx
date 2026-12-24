/**
 * Settings › Dictation's Vocabulary: the user's names and terms with the forms each is
 * misheard as. Add term and the pencil open a form in the table; the changes are the
 * dictation.vocabulary.* commands.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import type { DictationTermView } from "@/api/dictation";
import { errorMessage } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tip } from "@/components/ui/tooltip";
import { misheardForms } from "@/lib/dictation";
import { cn } from "@/lib/utils";
import { runCommandForResult } from "@/stores/commands";
import { setAddingTerm, useDictationVocabularyStore, useHoldDictationVocabulary } from "@/stores/dictationVocabulary";

/** How many terms show before "Show all". */
export const TERMS_SHOWN = 8;

/** Runs a dictation.vocabulary.* command; resolves to why it was refused, or null. */
async function change(name: "add" | "edit" | "remove", args: Record<string, string>): Promise<string | null> {
  let refused = "";
  const res = await runCommandForResult(`dictation.vocabulary.${name}`, args, {
    quiet: true,
    expected: (err) => {
      const why = errorMessage(err); // the daemon starts it small, for a CLI
      refused = why.charAt(0).toUpperCase() + why.slice(1);
      return true;
    },
  });
  return res ? null : refused;
}

const CELL = "py-2 pr-3 align-top";

/** The form of one term, as a row of the table: a new one, or `term` in its own place. Enter saves, Escape cancels. */
function TermForm({ term, onClose }: { term?: DictationTermView; onClose: () => void }) {
  const [spelling, setSpelling] = useState(term?.spelling ?? "");
  const [misheard, setMisheard] = useState(term?.misheard.join(", ") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const errorId = useId();

  // A frame later: opening the page scrolls to its top and gives its search the keyboard.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      first.current?.focus({ preventScroll: true });
      first.current?.scrollIntoView({ block: "nearest" });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  const save = () => {
    if (busy || spelling.trim() === "") return;
    const forms = misheardForms(misheard).join("\n");
    setBusy(true);
    void (term ? change("edit", { term: term.spelling, spelling, misheard: forms }) : change("add", { term: spelling, ...(forms && { misheard: forms }) })).then((refused) => {
      setBusy(false);
      setError(refused);
      if (refused === null) onClose();
    });
  };
  const input = (label: string, placeholder: string, value: string, set: (v: string) => void, ref?: React.Ref<HTMLInputElement>) => (
    <Input
      ref={ref}
      aria-label={label}
      aria-invalid={error !== null || undefined}
      aria-describedby={error === null ? undefined : errorId}
      placeholder={placeholder}
      value={value}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      // The margin brings the reason under the form into view with it.
      className="h-7 scroll-mb-16 text-body-sm"
      onChange={(e) => {
        set(e.target.value);
        setError(null);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        } else if (e.key === "Escape") {
          // The form's, not the sheet's.
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    />
  );
  return (
    <>
      <tr className="border-t border-cf-border" data-testid="dictation-term-form">
        <td className={CELL}>{input("Spell as", "kubectl", spelling, setSpelling, first)}</td>
        <td className={CELL}>{input("Misheard as", "cube cuttle, kube control", misheard, setMisheard)}</td>
        <td className="py-2 align-top">
          <div className="flex h-7 items-center justify-end gap-1.5">
            <Button size="xs" variant="ghost" className="text-cf-text-muted" onClick={onClose}>
              Cancel
            </Button>
            <Button size="xs" disabled={busy || spelling.trim() === ""} onClick={save}>
              {term ? "Save" : "Add"}
            </Button>
          </div>
        </td>
      </tr>
      {error !== null && (
        <tr>
          <td colSpan={3} className="pb-2">
            <p id={errorId} role="alert" className="text-caption text-cf-error-text">
              {error}
            </p>
          </td>
        </tr>
      )}
    </>
  );
}

function TermRow({ term, onEdit, onError }: { term: DictationTermView; onEdit: () => void; onError: (message: string | null) => void }) {
  return (
    <tr className="border-t border-cf-border" data-testid="dictation-term">
      <td className={cn(CELL, "text-body-sm break-words")}>{term.spelling}</td>
      <td className={cn(CELL, "text-body-sm break-words text-cf-text-muted")}>{term.misheard.join(", ")}</td>
      <td className="py-1.5 align-top">
        <div className="flex h-6 items-center justify-end gap-0.5">
          {term.learned && <span className="mr-1 rounded-sm bg-cf-surface-sunken px-1.5 py-px text-caption-sm">Learned</span>}
          <Tip label="Edit">
            <Button variant="ghost" size="icon-xs" className="text-cf-text-muted" aria-label={`Edit ${term.spelling}`} onClick={onEdit}>
              <Pencil />
            </Button>
          </Tip>
          <Tip label="Remove">
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-cf-text-muted"
              aria-label={`Remove ${term.spelling}`}
              onClick={() => {
                void change("remove", { term: term.spelling }).then(onError);
              }}
            >
              <X />
            </Button>
          </Tip>
        </div>
      </td>
    </tr>
  );
}

/** The Vocabulary row, its Add term button and the table under it (none while the list is empty). */
export function DictationVocabularyRow({ className }: { className?: string | undefined }) {
  useHoldDictationVocabulary();
  const terms = useDictationVocabularyStore((s) => s.terms);
  const adding = useDictationVocabularyStore((s) => s.adding);
  const [editing, setEditing] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const list = terms ?? [];
  const shown = all ? list : list.slice(0, TERMS_SHOWN);
  return (
    <div className={cn("px-4 py-3", className)} data-testid="dictation-vocabulary">
      <div className="flex items-center gap-6">
        <div className="min-w-0 flex-1">
          <span className="text-label">Vocabulary</span>
          <p className="mt-0.5 text-caption">Names and terms Whisper should spell your way.</p>
        </div>
        <Button
          ref={addButton}
          size="sm"
          variant="outline"
          // Not while the list loads: the palette opens the form before it comes, and Escape
          // gives this button the keyboard back, which a disabled one does not take.
          disabled={adding}
          onClick={() => {
            setEditing(null);
            setError(null);
            setAddingTerm(true);
          }}
        >
          Add term
        </Button>
      </div>
      {(adding || list.length > 0) && (
        <table className="mt-2 w-full table-fixed text-left">
          <thead>
            <tr className="text-caption">
              <th className="w-[30%] pb-1.5 font-normal">Spell as</th>
              <th className="pb-1.5 font-normal">Misheard as</th>
              <th className="w-32 pb-1.5" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {adding && (
              <TermForm
                onClose={() => {
                  setAddingTerm(false);
                  requestAnimationFrame(() => addButton.current?.focus());
                }}
              />
            )}
            {shown.map((t) =>
              t.spelling === editing ? (
                <TermForm
                  key={t.spelling}
                  term={t}
                  onClose={() => {
                    setEditing(null);
                  }}
                />
              ) : (
                <TermRow
                  key={t.spelling}
                  term={t}
                  onError={setError}
                  onEdit={() => {
                    setAddingTerm(false);
                    setError(null);
                    setEditing(t.spelling);
                  }}
                />
              ),
            )}
          </tbody>
        </table>
      )}
      {shown.length < list.length && (
        <button
          type="button"
          className="mt-1 text-link hover:underline"
          onClick={() => {
            setAll(true);
          }}
        >
          Show all {list.length} terms
        </button>
      )}
      {error !== null && (
        <p role="alert" className="mt-1 text-caption text-cf-error-text">
          {error}
        </p>
      )}
    </div>
  );
}
