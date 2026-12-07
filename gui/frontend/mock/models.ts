/** No generated code: component tests list the same models (src/test/composerWorld.ts). */

/** internal/model's registry, in order: values for --model, their labels and context windows (tokens). */
export const MODELS: readonly { value: string; label: string; contextWindow: number }[] = [
  { value: "claude-opus-5-5[1m]", label: "Opus 5.5", contextWindow: 1_000_000 },
  { value: "claude-sonnet-5-5[1m]", label: "Sonnet 5.5", contextWindow: 1_000_000 },
  { value: "claude-haiku-5-5[1m]", label: "Haiku 5.5", contextWindow: 1_000_000 },
  { value: "claude-4.5-haiku[1m]", label: "Haiku 4.5", contextWindow: 200_000 },
];

/** internal/model's retired models, each with its replacement (the model fields' enumReplaced). */
export const RETIRED_MODELS: Readonly<Record<string, string>> = {
  "claude-opus-4-8[1m]": "claude-opus-5-5[1m]",
  "claude-opus-4-7[1m]": "claude-opus-5-5[1m]",
  "claude-sonnet-5[1m]": "claude-sonnet-5-5[1m]",
  "claude-sonnet-4-6[1m]": "claude-sonnet-5-5[1m]",
};
