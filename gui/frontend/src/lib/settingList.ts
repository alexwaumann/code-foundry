/**
 * A list setting's value (SettingTypeView "list"). It travels as text, as every setting's does:
 * a JSON array of strings, so that "" still resets it and [] is the empty list
 * (internal/settingvalue). A text input shows it with commas between the items.
 */

/** The items of a value; none for a text that is no list. */
export function settingList(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const items: unknown = JSON.parse(value);
    return Array.isArray(items) ? items.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export const listSetting = (items: Iterable<string>): string => JSON.stringify([...items]);

/** The items as a text input shows them. */
export const typedList = (items: readonly string[]): string => items.join(", ");

/** The items somebody typed: what is between commas or line breaks, trimmed, blanks dropped (settingvalue.Split). */
export function splitTyped(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}
