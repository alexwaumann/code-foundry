/** A setting's value in its forms, as internal/settingvalue turns one into another. */
import { SettingType } from "../src/gen/codefoundry/v1/settings_pb";
import { listSetting, settingList, splitTyped, typedList } from "../src/lib/settingList";
import { CommandError } from "./errors";
import { goQuote } from "./invoke";

/** DecodeList: the items of a list's text, or its error. */
export function decodeList(text: string): string[] {
  let items: unknown;
  try {
    items = JSON.parse(text);
  } catch {
    items = undefined;
  }
  if (!Array.isArray(items) || items.some((x) => typeof x !== "string")) throw new Error(`want a list, got ${goQuote(text)}`);
  return items as string[];
}

/** ParseTyped: the value a person or a page gave settings.set, as it travels. */
export function parseTyped(key: string, type: SettingType, text: string): string {
  const refuse = (why: string) => new CommandError("invalid", `${key}: ${why}`);
  if (type !== SettingType.LIST) {
    if (text === "") throw refuse("an empty value; `code-foundry settings reset` returns a setting to its default");
    return text;
  }
  let json = true;
  try {
    decodeList(text);
  } catch {
    json = false;
  }
  if (json) throw refuse("write a list with commas between its items, such as a,b, and not as JSON");
  return listSetting(splitTyped(text));
}

/** Typed: a value as parseTyped reads it. */
export const typed = (type: SettingType, text: string): string => (type === SettingType.LIST ? typedList(settingList(text)) : text);

/** Public: a value as the public contract has it. */
export function publicSetting(type: SettingType, text: string): string | number | boolean | string[] {
  if (type === SettingType.INT && /^-?\d+$/.test(text)) return Number(text);
  if (type === SettingType.BOOL && (text === "true" || text === "false")) return text === "true";
  return type === SettingType.LIST ? settingList(text) : text;
}
