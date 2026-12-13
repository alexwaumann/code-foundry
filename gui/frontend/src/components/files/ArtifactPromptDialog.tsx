import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { basename, tildify } from "@/lib/path";
import { permissionTitles } from "./permissionTitles";
import type { ArtifactPrompt } from "./artifactSession";

export function ArtifactPromptDialog({ path, prompt }: { path: string; prompt: ArtifactPrompt }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) prompt.answer("cancelled"); }}>
      <DialogContent data-testid="artifact-request" className="flex max-h-[76vh] w-[28rem] flex-col overflow-hidden">
        <DialogHeader className="shrink-0 px-5 pt-5 pb-4">
          <div className="flex items-center gap-2 text-cf-text">
            <ShieldCheck className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
            <DialogTitle>Artifact permissions</DialogTitle>
          </div>
          <DialogDescription className="mt-2 break-words text-body-sm text-cf-text">
            <bdi className="font-medium">{basename(path)}</bdi> is requesting access to Code Foundry.
          </DialogDescription>
          <p className="break-all text-caption-sm text-cf-text-muted"><bdi>{tildify(path)}</bdi></p>
        </DialogHeader>
        <ul className="min-h-0 divide-y divide-cf-divider overflow-y-auto border-y border-cf-divider bg-cf-surface">
          {prompt.groups.map(group => (
            <li key={group.name} className="px-5 py-3">
              <div className="text-body font-medium text-cf-text">{permissionTitles[group.name] ?? group.name}</div>
              <p className="mt-0.5 text-caption text-cf-text-muted first-letter:uppercase">{group.description}.</p>
            </li>
          ))}
        </ul>
        <p className="px-5 pt-3 text-caption text-cf-text-muted">Your choice is saved for this artifact. Change it anytime in Permissions.</p>
        <DialogFooter className="shrink-0 p-4">
          <Button variant="outline" onClick={() => { prompt.answer("deny"); }}>Deny</Button>
          <Button onClick={() => { prompt.answer("allow"); }}>Allow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
