import { useShallow } from "zustand/react/shallow";
import { CatalogNotice } from "@/components/settings/catalog/CatalogList";
import { readWords } from "@/components/settings/catalog/model";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { useNow } from "@/lib/clock";
import { refreshSkillMarketplaces, useSkillMarketplaceStore, useSkillRefreshing, useSkillRegistriesError } from "@/stores/skill";
import { registryCounts } from "./model";

/** One marketplace: its name and when it was read, then where it is and what it holds, apart; a shallow clone, a failure and what the read skipped, in words. */
function RegistryRow({ name }: { name: string }) {
  const r = useSkillMarketplaceStore((s) => s.registries?.registries.find((x) => x.name === name));
  const now = useNow(60_000);
  if (!r) return null;
  const where = r.repo || r.url || r.dir;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-cf-border px-3 py-2" data-testid="skill-registry" data-name={r.name} data-error={r.error ? "true" : undefined}>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate text-body-sm text-cf-text">{r.name}</span>
        <span className="ml-auto shrink-0 text-caption tabular-nums" data-testid="skill-registry-read">{readWords(r.readAtMs, now)}</span>
      </div>
      <div className="flex min-w-0 items-baseline gap-3 text-caption">
        {where && (
          <Tip label={where} whenTruncated>
            <span className="min-w-0 truncate" data-testid="skill-registry-where">{where}</span>
          </Tip>
        )}
        <span className="ml-auto shrink-0 tabular-nums" data-testid="skill-registry-counts">{registryCounts(r)}</span>
      </div>
      {r.shallow && (
        <p className="text-caption" data-testid="skill-registry-shallow">
          A shallow clone: every skill shows the clone&apos;s last commit date until Claude Code fetches its history.
        </p>
      )}
      {r.error && (
        <p className="text-caption break-words text-cf-warning-text" role="alert" data-testid="skill-registry-error">
          Could not read or update it: {r.error}
        </p>
      )}
      {r.issues.map((i) => (
        <p key={i} className="text-caption break-words text-cf-warning-text" data-testid="skill-registry-issue">
          {i}
        </p>
      ))}
    </li>
  );
}

/**
 * Settings → Skills' Marketplaces, from the page's ⋯ menu: the marketplaces Claude Code has
 * (`claude plugin marketplace list`), as Code Foundry last read their checkouts. There is no
 * field to add one: Claude Code owns the list, so the empty state says how. Refresh is the
 * page menu's Refresh marketplaces.
 */
export function RegistriesDialog({ onClose }: { onClose: () => void }) {
  const names = useSkillMarketplaceStore(useShallow((s) => s.registries?.registries.map((r) => r.name) ?? []));
  const loaded = useSkillMarketplaceStore((s) => s.registries !== null);
  const listError = useSkillMarketplaceStore((s) => s.registries?.error ?? "");
  const expected = useSkillMarketplaceStore((s) => s.registries?.expectedMarketplace || "ai-marketplace");
  const error = useSkillRegistriesError();
  const refreshing = useSkillRefreshing();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent width={560} className="max-h-[80vh] overflow-y-auto" data-testid="skill-registries">
        <DialogHeader>
          <DialogTitle>Skill marketplaces</DialogTitle>
          <DialogSubtitle>
            <DialogDescription>The ones Claude Code knows</DialogDescription>
          </DialogSubtitle>
        </DialogHeader>
        <DialogBody>
          {error && (
            <CatalogNotice tone="error" testId="skill-registries-error">
              Cannot read the marketplaces: {error}
            </CatalogNotice>
          )}
          {listError && (
            <CatalogNotice tone="warning" testId="skill-registries-list-error">
              claude plugin marketplace list failed, so these are the last ones read: {listError}
            </CatalogNotice>
          )}
          {!loaded && !error && <p className="text-caption">Loading…</p>}
          {loaded && names.length === 0 && (
            <p className="text-caption" data-testid="skill-registries-none">
              No marketplace is configured. Add your organization&apos;s with <code className="text-code">claude plugin marketplace add &lt;owner/repo&gt;</code> (for example {expected}) and Refresh.
            </p>
          )}
          {names.length > 0 && (
            <ul className="grid gap-2">
              {names.map((n) => (
                <RegistryRow key={n} name={n} />
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogButtons
          start={
            <DialogButton disabled={refreshing} onClick={() => void refreshSkillMarketplaces()} data-testid="skill-registries-refresh">
              {refreshing ? "Refreshing…" : "Refresh"}
            </DialogButton>
          }
        >
          <DialogButton onClick={onClose} data-testid="skill-registries-close">Close</DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}
