import { Flame, SettingFlame } from "../components/Flame";
import { useEmberEnabled } from "../stores/ember";

/** The settings nav's icon for Ember's page: its flame, asleep while Ember is off. */
export function FlameNavIcon({ className }: { className?: string }) {
  const enabled = useEmberEnabled();
  return <Flame state="idle" size="nav" still asleep={!enabled} className={className} />;
}

/** Enable Ember's mark at the start of its row, given the setting's value. */
export function EnabledFlame({ value }: { value: string }) {
  return <SettingFlame enabled={value === "true"} />;
}
