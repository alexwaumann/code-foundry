/**
 * internal/model's registry, as cmd/mockgen writes it (mock/gen/models.json; `make mockgen`).
 * Component tests list the same models (src/test/composerWorld.ts).
 */
import registry from "./gen/models.json";

/** The registry, in order: values for --model, their labels and context windows (tokens). */
export const MODELS: readonly { value: string; label: string; contextWindow: number }[] = registry.models;

/** The retired models, each with its replacement (the model fields' enumReplaced). */
export const RETIRED_MODELS: Readonly<Record<string, string>> = registry.retired;

/** The effort levels offered, lowest first, with their labels (model.EffortValues, EffortLabel). */
export const EFFORT_LEVELS: readonly { value: string; label: string }[] = registry.efforts;

/** The retired effort levels, each with its replacement (model.RetiredEfforts). */
export const RETIRED_EFFORTS: Readonly<Record<string, string>> = registry.retiredEfforts;

/** model.Default, UtilityDefault, EmberDefault and EmberWorkersDefault. */
export const MODEL_DEFAULTS = { thread: registry.default, utility: registry.utilityDefault, ember: registry.emberDefault, emberWorkers: registry.emberWorkersDefault } as const;

/** The aliases Claude takes for a model (`claude --model`, set_model). */
const CLAUDE_ALIASES = ["default", "best", "opus", "sonnet", "haiku", "opusplan"];

/**
 * Whether a running Claude knows model (its set_model answers "Model 'x' not found" else): an
 * alias or a claude-* model id, with or without its "[1m]". The mock's stand-in for Claude's
 * own list, which the daemon does not hold: the daemon passes any well-formed model to Claude
 * (validateModelEffort), so a model outside the registry (claude-fable-5-2, an older
 * claude-haiku-4-5) is Claude's to take, and only a name that is no Claude model is refused.
 */
export function claudeKnows(model: string): boolean {
  const base = model.replace(/\[1m\]$/, "");
  return CLAUDE_ALIASES.includes(base) || /^claude-[a-z0-9.-]+$/.test(base);
}
