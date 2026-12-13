import { PermissionDialog } from "@/components/permissions/PermissionDialog";
import { permissionRows } from "@/components/permissions/permissions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { basename, tildify } from "@/lib/path";
import type { ArtifactPrompt } from "./artifactSession";

export function ArtifactPromptDialog({ path, prompt }: { path: string; prompt: ArtifactPrompt }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) prompt.answer("cancelled"); }}>
      <PermissionDialog kind="artifact" rows={permissionRows(prompt.groups)}
        heading={<>Let <bdi>{basename(path)}</bdi> access Code Foundry?</>}
        description={<bdi>{tildify(path)}</bdi>}>
        <Button variant="outline" onClick={() => { prompt.answer("deny"); }}>Deny</Button>
        <Button onClick={() => { prompt.answer("allow"); }}>Allow access</Button>
      </PermissionDialog>
    </Dialog>
  );
}
