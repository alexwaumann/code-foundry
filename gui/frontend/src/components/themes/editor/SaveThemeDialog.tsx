import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogNotice,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useColorScheme, useThemeSlots } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { draftRefusal, fixSlotContrast, saveEdits, setSaveOpen, unpinSlot, useEditorAnalysis, useThemeEditorStore } from "@/stores/themeEditor";
import { askForTheme } from "@/stores/themeCards";
import { themeById, userThemes } from "@/themes";
import { fixContrast, type ContrastFix } from "@/themes/contrast";
import { MarkBadge } from "./ThemeInspector";
import { ratioText, shortName } from "./model";

/** The Save… modal, while the editor asks for it. */
export function SaveThemeDialog() {
  const open = useThemeEditorStore((s) => s.saveOpen);
  if (!open) return null;
  return <SaveBody />;
}

/**
 * Name (a rename keeps the id), where the theme is from, its problems with one-click
 * fixes (a failing pair's Fix, a stale pin's Re-derive), "Use it as my … theme now", and
 * Save. Saving with contrast problems or stale pins is allowed; with what theme.save
 * would refuse (draftRefusal: a surface its scheme cannot carry, a name it does not take)
 * Save is held and says why.
 */
function SaveBody() {
  const draft = useThemeEditorStore((s) => s.draft);
  const saving = useThemeEditorStore((s) => s.saving);
  const analysis = useEditorAnalysis();
  const inUse = useColorScheme();
  const slots = useThemeSlots();
  const [name, setName] = useState(draft?.name ?? "");
  const [apply, setApply] = useState(draft?.scheme === inUse);
  const [pair, setPair] = useState(false);
  // What each failing slot's Fix would do, once per draft: a slot no value mends says so instead.
  const fixes = useMemo(() => (draft && analysis && analysis.refusal?.kind !== "scheme" ? new Map([...analysis.failing.keys()].map((slot) => [slot, fixContrast(draft, slot)])) : new Map<string, ContrastFix | null>()), [draft, analysis]);
  if (!draft || !analysis) return null;
  // A theme with no pair yet can ask the model for one once it is saved: a composer filled in to ask (composer.open).
  const other = draft.scheme === "dark" ? "light" : "dark";
  const canPair = !draft.pair;
  const isSlot = slots[draft.scheme] === draft.id;
  const from = draft.from ? (themeById.get(draft.from)?.name ?? draft.from) : "";
  // What theme.save would refuse, with the name being typed: no "save anyway" for that.
  const refusal = draftRefusal(draft, name.trim() || draft.name);
  const nameLength = Array.from(name.trim()).length;
  const sameName = name.trim() !== "" && userThemes().some((t) => t.id !== draft.id && t.name.trim().toLowerCase() === name.trim().toLowerCase());
  // One line per failing slot, at its worst pair. A surface its scheme cannot carry fails most pairs: only that is listed.
  const failing = refusal?.kind === "scheme" ? [] : [...analysis.failing.entries()].map(([slot, rows]) => ({ slot, worst: rows.reduce((a, b) => (b.ratio / b.required < a.ratio / a.required ? b : a)) }));
  const stale = refusal?.kind === "scheme" ? [] : analysis.stale;
  const problems = failing.length + stale.length + (refusal ? 1 : 0);
  const save = () => {
    if (refusal) return;
    const asked = { id: draft.id, name: name.trim() || draft.name, scheme: draft.scheme };
    void saveEdits({ name, apply: apply && !isSlot }).then((ok) => {
      if (ok && pair && canPair) void askForTheme(asked);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) setSaveOpen(false);
      }}
    >
      <DialogContent width={448} className="max-h-[80vh] overflow-y-auto" data-testid="theme-save-dialog">
        <DialogHeader>
          <DialogTitle>Save theme</DialogTitle>
          <DialogSubtitle>
            {from && (
              <span>
                Based on <span className="text-cf-text">{from}</span>
              </span>
            )}
            <DialogDescription>{draft.scheme === "dark" ? "A dark theme" : "A light theme"}</DialogDescription>
            {problems === 0 && <span data-testid="theme-save-clean">Every colour pair is readable</span>}
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-1.5">
            <label htmlFor="theme-save-name" className="text-label">Name</label>
            {/* No maxLength: a longer paste would be cut without a word; the count and the refusal say so instead. */}
            <Input
              id="theme-save-name"
              value={name}
              aria-invalid={refusal?.kind === "file" || undefined}
              onChange={(e) => {
                setName(e.target.value);
              }}
              data-testid="theme-save-name"
            />
            {(sameName || nameLength > 60) && (
              <p className="flex gap-2 text-caption" data-testid="theme-save-name-hint">
                {sameName && <span>Another of your themes is called this.</span>}
                {nameLength > 60 && <span className={cn("ml-auto", nameLength > 80 && "text-cf-error-text")}>{nameLength}/80</span>}
              </p>
            )}
          </div>
          {failing.length + stale.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-cf-divider p-2.5" data-testid="theme-save-problems">
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {failing.map(({ slot, worst }) => {
                  const fix = fixes.get(slot);
                  return (
                    <li key={slot} className="flex items-center gap-2 text-body-sm" data-testid="theme-save-contrast">
                      <MarkBadge tone="error">{ratioText(worst.ratio)}</MarkBadge>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2">
                          {shortName(slot)} on {shortName(worst.against)}
                        </span>
                        {fix?.kind === "none" && (
                          <span className="block text-caption-sm" data-testid="theme-save-unfixable">
                            {fix.reason === "unreachable"
                              ? `No color on ${shortName(fix.against)} reaches ${String(fix.required)}:1; change the surface or the base color.`
                              : "Fixing it here makes more pairs fail (colors derived from it move too); change the base color instead."}
                          </span>
                        )}
                      </span>
                      {fix && fix.kind !== "none" && (
                        <Button type="button" variant="link" size="xs" className="px-1" onClick={() => { fixSlotContrast(slot); }} data-testid="theme-save-fix">
                          Fix
                        </Button>
                      )}
                    </li>
                  );
                })}
                {stale.map((p) => (
                  <li key={p.slot} className="flex items-center gap-2 text-body-sm" data-testid="theme-save-stale">
                    <MarkBadge tone="warning">stale</MarkBadge>
                    <span className="min-w-0 flex-1 line-clamp-2">
                      {shortName(p.slot)} pinned before the base changed
                    </span>
                    <Button type="button" variant="link" size="xs" className="px-1" onClick={() => { unpinSlot(p.slot); }} data-testid="theme-save-rederive">
                      Re-derive
                    </Button>
                  </li>
                ))}
              </ul>
              {!refusal && <p className="text-caption-sm">You can save anyway.</p>}
            </div>
          )}
          {isSlot ? (
            <p className="text-caption">It is your {draft.scheme} theme: the window repaints when it is saved.</p>
          ) : (
            <label className="flex items-center gap-2 text-body-sm">
              <Checkbox checked={apply} onCheckedChange={(v) => { setApply(v === true); }} data-testid="theme-save-apply" />
              Use it as my {draft.scheme} theme now
            </label>
          )}
          {canPair && (
            // The checkbox centred on its two lines: they are one choice.
            <label className="flex items-center gap-2">
              <Checkbox checked={pair} onCheckedChange={(v) => { setPair(v === true); }} data-testid="theme-save-pair" />
              <span className="min-w-0">
                <span className="block text-body-sm">Also make a {other} one</span>
                <span className="block text-caption">A thread makes it</span>
              </span>
            </label>
          )}
        </DialogBody>
        {refusal && (
          <DialogNotice tone="error" data-testid="theme-save-refusal">
            {refusal.kind === "file" ? `Cannot save: ${refusal.message}` : refusal.message}
          </DialogNotice>
        )}
        <DialogButtons>
          <DialogButton onClick={() => { setSaveOpen(false); }}>Cancel</DialogButton>
          <DialogButton main onClick={save} disabled={saving || !name.trim() || refusal !== null} data-testid="theme-save-submit">
            {apply && !isSlot ? "Save and use" : "Save"}
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
