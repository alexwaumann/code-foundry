import type { NamedTagKind } from "@/lib/namedTags";
import { namedTagLabel } from "@/lib/namedTags";

/**
 * What a named tag shows (lib/namedTags.ts), in the composer and in a sent bubble: each kind
 * registers the hook that tells it, rather than a case in each view (namedTagKinds.ts loads them).
 */
export interface NamedTagInfo {
  /** Its current name; the label it was inserted with when the record is not known. */
  name: string;
  known: boolean;
  /** The tooltip's first line, and a muted second one ("" for none). */
  tip: string;
  detail: string;
  /** What a screen reader says of it. */
  ariaLabel: string;
}

type UseInfo = (id: string, label: string) => NamedTagInfo;

const hooks = new Map<string, UseInfo>();

export function registerNamedTagInfo(kind: NamedTagKind, useInfo: UseInfo): void {
  hooks.set(kind, useInfo);
}

/** A kind that registered no hook: its label, and no tooltip. */
function useUnknownKind(id: string, label: string): NamedTagInfo {
  const name = namedTagLabel(label, id);
  return { name, known: false, tip: "", detail: "", ariaLabel: name };
}

/** The info of a tag. A tag's kind never changes, so the hook it calls stays the same. */
export function useNamedTagInfo(kind: NamedTagKind, id: string, label: string): NamedTagInfo {
  const useInfo = hooks.get(kind) ?? useUnknownKind;
  return useInfo(id, label);
}
