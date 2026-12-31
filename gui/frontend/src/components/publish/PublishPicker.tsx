import { useId } from "react";
import { Building2, Check, ChevronDown, Globe, Loader2, Lock, User, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { defaultVisibility, keepVisibility, visibilityLabels, visibilityOptions, type Visibility } from "@/lib/publish";
import type { OwnersState, PublishChoice } from "./usePublishOwners";

const visibilityIcons: Record<Visibility, typeof Globe> = { public: Globe, internal: Users, private: Lock };

/** Under a visibility in its menu: who can see it, where the name alone does not say. */
const visibilityLines: Partial<Record<Visibility, string>> = {
  internal: "Members of the organization's enterprise",
};

/** A menu's button drawn as a field: what is picked, and the chevron at its right. */
const triggerClass = "w-full justify-between font-normal";

/**
 * Owner and Who can see it for a GitHub repository, side by side (the New tab, a refused
 * publish and the publish dialog). Only the visibilities an owner allows are offered when GitHub
 * tells us its policy; all three, with a line under them, when it does not (only org owners see
 * it). What GitHub refused is the caller's to show, above its buttons.
 */
export function PublishPicker({
  owners,
  value,
  onChange,
  disabled = false,
}: {
  owners: OwnersState;
  value: PublishChoice;
  onChange: (next: PublishChoice) => void;
  disabled?: boolean;
}) {
  const ownerLabel = useId();
  const visibilityLabel = useId();
  if (owners.state === "loading") {
    return (
      <p className="flex items-center gap-2 text-caption" data-testid="publish-owners-loading">
        <Loader2 className="size-3 animate-spin" aria-hidden /> Asking GitHub where you can publish…
      </p>
    );
  }
  if (owners.state === "error") {
    return (
      <p className="text-caption whitespace-pre-wrap text-cf-error-text" role="alert" data-testid="publish-owners-error">
        Cannot list your GitHub accounts: {owners.message}
      </p>
    );
  }
  const owner = owners.owners.find((o) => o.login === value.owner);
  const options = visibilityOptions(owner);
  const VisibilityIcon = value.visibility ? visibilityIcons[value.visibility] : Lock;
  return (
    <div className="grid gap-1.5" data-testid="publish-picker">
      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <span className="text-label" id={ownerLabel}>
            Owner
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={disabled}>
              <Button type="button" variant="outline" size="sm" className={triggerClass} aria-labelledby={ownerLabel} data-testid="publish-owner" data-owner={value.owner}>
                <span className="flex min-w-0 items-center gap-1.5">
                  {owner?.kind === "org" ? <Building2 aria-hidden /> : <User aria-hidden />}
                  <span className="truncate">{value.owner || "Choose an owner"}</span>
                </span>
                <ChevronDown className="opacity-50" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-(--radix-dropdown-menu-trigger-width)" data-testid="publish-owner-menu">
              {owners.owners.map((o) => (
                <DropdownMenuItem
                  key={o.login}
                  data-testid="publish-owner-option"
                  data-login={o.login}
                  onSelect={() => {
                    onChange({ ...value, owner: o.login, visibility: value.picked ? keepVisibility(value.visibility, o) : defaultVisibility(o) });
                  }}
                >
                  {o.kind === "org" ? <Building2 aria-hidden /> : <User aria-hidden />}
                  <span className="truncate">{o.login}</span>
                  <span className="ml-auto text-caption">{o.kind === "org" ? "organization" : "you"}</span>
                  {o.login === value.owner && <Check className="size-3.5" aria-hidden />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <span className="text-label" id={visibilityLabel}>
            Who can see it
          </span>
          {options.length === 0 ? (
            <span className="flex h-8 items-center text-caption text-cf-error-text" data-testid="publish-visibility-none">
              {value.owner} lets members create none
            </span>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={disabled}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={triggerClass}
                  aria-labelledby={visibilityLabel}
                  data-testid="publish-visibility"
                  data-value={value.visibility ?? ""}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <VisibilityIcon aria-hidden />
                    <span className="truncate">{value.visibility ? visibilityLabels[value.visibility] : "Choose"}</span>
                  </span>
                  <ChevronDown className="opacity-50" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-(--radix-dropdown-menu-trigger-width)" data-testid="publish-visibility-menu">
                {options.map((v) => {
                  const Icon = visibilityIcons[v];
                  const line = visibilityLines[v];
                  return (
                    <DropdownMenuItem
                      key={v}
                      data-testid={`publish-visibility-${v}`}
                      data-checked={v === value.visibility || undefined}
                      onSelect={() => {
                        onChange({ ...value, visibility: v, picked: true });
                      }}
                    >
                      <Icon aria-hidden />
                      <span className="flex min-w-0 flex-col">
                        <span>{visibilityLabels[v]}</span>
                        {line && <span className="text-caption">{line}</span>}
                      </span>
                      {v === value.visibility && <Check className="ml-auto size-3.5" aria-hidden />}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {owner && !owner.known && (
        <p className="text-caption" data-testid="publish-visibility-hint">
          GitHub does not show {owner.login}'s repository policy to members, so every choice is offered. GitHub may refuse the one you pick.
        </p>
      )}
    </div>
  );
}
