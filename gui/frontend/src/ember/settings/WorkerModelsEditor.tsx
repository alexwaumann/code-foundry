import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { toggleModel } from "@/ember/lib/ember";
import { listSetting, settingList } from "@/lib/settingList";
import { cn } from "@/lib/utils";
import { useModelChoices } from "@/stores/settings";
import type { EditorProps } from "@/components/settings/editor";

/**
 * ember.worker_models: one chip per model of the registry (its label, "Opus 5.5"), pressed
 * while the model is in the list; a click toggles it. The last pressed chip cannot be
 * released (Ember needs one). A model added goes to the end: new workers take the list in
 * order, round robin. Every model is shown, so there is no "+ Add".
 */
export function WorkerModelsEditor({ field, value, pending, invalid, commit }: EditorProps) {
  const models = useModelChoices();
  const list = settingList(value);
  return (
    <div className="flex flex-wrap justify-end gap-1.5" role="group" aria-label={field.title} aria-invalid={invalid || undefined} data-testid="ember-worker-models">
      {models.map((m) => {
        const on = list.includes(m.value);
        const last = on && list.length === 1;
        const chip = (
          <Button
            key={m.value}
            type="button"
            variant="outline"
            size="xs"
            aria-pressed={on}
            aria-disabled={last || undefined}
            data-model={m.value}
            className={cn("rounded-full px-2.5 font-medium", on ? "border-cf-info bg-cf-info-surface text-cf-text hover:bg-cf-info/18 dark:border-cf-info dark:bg-cf-info-surface dark:hover:bg-cf-info/18" : "text-cf-text-muted")}
            onClick={() => {
              if (last || pending) return;
              commit(listSetting(toggleModel(list, m.value)));
            }}
          >
            {on && <Check aria-hidden />}
            {m.label}
          </Button>
        );
        return last ? (
          <Tip key={m.value} label="Ember needs at least one worker model">
            {chip}
          </Tip>
        ) : (
          chip
        );
      })}
    </div>
  );
}
