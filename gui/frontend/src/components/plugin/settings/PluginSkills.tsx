import { useState } from "react";
import type { PluginSkillView } from "@/api/plugin";
import { Switch } from "@/components/ui/switch";
import { Tip } from "@/components/ui/tooltip";
import { setPluginSkill } from "@/stores/pluginRegistry";

/**
 * What a plugin teaches every thread (its manifest's skills): one row per skill, `/name`, its
 * description and its switch. The daemon puts an enabled plugin's skills that are on in the
 * folder every thread's claude loads, and Claude Code picks a change up in running sessions.
 */
export function PluginSkills({ plugin, skills }: { plugin: string; skills: readonly PluginSkillView[] }) {
  if (skills.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="plugin-skills">
      <p className="text-caption-sm font-medium text-cf-text">Skills for agents</p>
      <ul className="flex min-w-0 flex-col rounded-md border border-cf-border">
        {skills.map((k, i) => (
          <SkillRow key={k.name} plugin={plugin} skill={k} first={i === 0} />
        ))}
      </ul>
      <p className="text-caption-sm text-cf-text-muted">Every thread can use these. A change applies to running threads at once.</p>
    </div>
  );
}

/** One skill: the switch shows the choice at once and goes back if the daemon refuses it. */
function SkillRow({ plugin, skill, first }: { plugin: string; skill: PluginSkillView; first: boolean }) {
  const [want, setWant] = useState<boolean | null>(null);
  const checked = want ?? skill.enabled;
  return (
    <li className={first ? "flex min-w-0 items-center gap-3 px-3 py-2" : "flex min-w-0 items-center gap-3 border-t border-cf-border px-3 py-2"} data-testid="plugin-skill" data-skill={skill.name}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-code text-cf-text">/{skill.name}</span>
        {skill.description && (
          <Tip label={skill.description} whenTruncated>
            <span className="truncate text-caption-sm text-cf-text-muted" data-testid="plugin-skill-description">
              {skill.description}
            </span>
          </Tip>
        )}
      </div>
      <Switch
        size="sm"
        checked={checked}
        disabled={want !== null}
        aria-label={`/${skill.name} for agents`}
        onCheckedChange={(on) => {
          setWant(on);
          void setPluginSkill(plugin, skill.name, on).finally(() => {
            setWant(null);
          });
        }}
        data-testid="plugin-skill-switch"
      />
    </li>
  );
}
