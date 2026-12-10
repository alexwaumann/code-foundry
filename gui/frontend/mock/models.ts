/**
 * internal/model's registry, as cmd/mockgen writes it (mock/gen/models.json; `make mockgen`).
 * Component tests list the same models (src/test/composerWorld.ts).
 */
import registry from "./gen/models.json";

/** The registry, in order: values for --model, their labels and context windows (tokens). */
export const MODELS: readonly { value: string; label: string; contextWindow: number }[] = registry.models;

/** The retired models, each with its replacement (the model fields' enumReplaced). */
export const RETIRED_MODELS: Readonly<Record<string, string>> = registry.retired;

/** model.Default, UtilityDefault, EmberDefault and EmberWorkersDefault. */
export const MODEL_DEFAULTS = { thread: registry.default, utility: registry.utilityDefault, ember: registry.emberDefault, emberWorkers: registry.emberWorkersDefault } as const;

/** The aliases Claude takes for a model (`claude --model`, set_model). */
const CLAUDE_ALIASES = ["default", "best", "opus", "sonnet", "haiku", "opusplan"];

/**
 * Whether a running Claude knows model (its set_model answers "Model 'x' not found" else): an
 * alias or a registry model, current or retired, with or without its "[1m]". The mock's
 * stand-in for Claude's own list, which the daemon does not hold.
 */
export function claudeKnows(model: string): boolean {
  const base = model.replace(/\[1m\]$/, "");
  return CLAUDE_ALIASES.includes(base) || [...MODELS.map((m) => m.value), ...Object.keys(RETIRED_MODELS)].some((v) => v.replace(/\[1m\]$/, "") === base);
}
