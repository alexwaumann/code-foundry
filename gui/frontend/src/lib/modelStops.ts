/**
 * The composer's model track (components/compose/ModelControls): the registry's models
 * smallest to largest, and the one word under each stop. The order comes from each
 * model's family, not from its id, so a new or retired model lands in place.
 */
import type { Choice } from "./compose";

type Family = "haiku" | "sonnet" | "opus" | "fable";

/** Smallest to largest. A model of no known family goes last. */
const RANK: Readonly<Record<Family, number>> = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };

/** The word under a family's stop; a family without one shows none. */
const WORDS: Readonly<Partial<Record<Family, string>>> = { haiku: "Fast", sonnet: "Balanced", opus: "Smartest" };

const FAMILY_RE = /(haiku|sonnet|opus|fable|mythos)/;

/** A model's family from its id, else its label ("claude-4.5-haiku", "Haiku 4.5"); mythos counts as fable. */
export function stopFamily(c: Choice): Family | undefined {
  const f = FAMILY_RE.exec(c.value.toLowerCase())?.[1] ?? FAMILY_RE.exec(c.label.toLowerCase())?.[1];
  if (f === undefined) return undefined;
  return f === "mythos" ? "fable" : (f as Family);
}

/** The version numbers in an id without its context suffix: "claude-opus-4-8[1m]" is [4, 8]. */
function version(id: string): number[] {
  return (id.replace(/[[@].*$/, "").replace(/-\d{8}$/, "").match(/\d+/g) ?? []).map(Number);
}

/** The models smallest family first, and within a family the older version first; unknown ones last, in registry order. */
export function modelStops(choices: readonly Choice[]): Choice[] {
  const rank = (c: Choice) => {
    const f = stopFamily(c);
    return f ? RANK[f] : Number.MAX_SAFE_INTEGER;
  };
  return choices
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const d = rank(a.c) - rank(b.c);
      if (d !== 0 || !stopFamily(a.c)) return d || a.i - b.i;
      const va = version(a.c.value);
      const vb = version(b.c.value);
      for (let k = 0; k < Math.max(va.length, vb.length); k++) {
        const v = (va[k] ?? 0) - (vb[k] ?? 0);
        if (v !== 0) return v;
      }
      return a.i - b.i;
    })
    .map(({ c }) => c);
}

/** The muted word under a model's stop: "Fast", "Balanced", "Smartest"; "" for a family without one. */
export function stopWord(c: Choice): string {
  const f = stopFamily(c);
  return (f && WORDS[f]) ?? "";
}
