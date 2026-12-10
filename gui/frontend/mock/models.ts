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
