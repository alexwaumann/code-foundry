import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useProjectsStore } from "@/stores/projects";

/** One registered project as a checkbox row, in the New and Edit Workspace dialogs. */
export function ProjectOption({ projectId, checked, disabled, onChange, testId }: { projectId: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void; testId: string }) {
  const name = useProjectsStore((s) => s.byId[projectId]?.name ?? projectId);
  const id = useId();
  return (
    <div className="flex h-7 items-center gap-2 rounded-md px-2 hover:bg-cf-control-hover" data-testid={testId} data-project={projectId}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => {
          onChange(v === true);
        }}
      />
      <Label htmlFor={id} className="min-w-0 flex-1 truncate text-body">
        {name}
      </Label>
    </div>
  );
}
