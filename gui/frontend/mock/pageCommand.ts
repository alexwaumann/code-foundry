/**
 * A plugin's command that an HTML page runs by its name, as an act (internal/store/plugin
 * page_command.go): the command checks its arguments and asks what it asks, and the page gets its
 * JSON as it is. Without a click it runs nothing.
 */
import { create } from "@bufbuild/protobuf";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import type { Outcome, Run } from "./artifactActions";
import { CommandError } from "./errors";
import { PLUGIN_NAMES } from "./gen";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { commandsHeld, holdCommand } from "./bridge";
import { ConfirmNeeded, type World } from "./world";
import { upfrontAnswer, type Upfront } from "./appDialogs";

/** plugin.PluginCommand: plugin.<name>.<command>, and none of the host's own plugin.* verbs. */
export function isPluginCommand(name: string): boolean {
  const [head, plugin, ...rest] = name.split(".");
  return head === "plugin" && rest.length > 0 && !PLUGIN_NAMES.reserved.includes(plugin ?? "");
}

const unknown = (name: string) => pageReadFailed(`unknown command ${goQuote(name)}`);

/** WithoutGesture: a plugin's command with no click. A name that is no command says so first. */
export function withoutGesture(world: World, name: string): Error {
  if (!world.listCommands(undefined, true).some((c) => c.name === name)) return unknown(name);
  return pageReadFailed(`${name} changes something, so it runs only within 5 s of a click or key press in the page: start it in the handler, before slow awaits`, "gesture");
}

/** pageCommandArgs: one JSON object, of what cf.run has always taken (bridge.js flagsOf): a text, a number or a boolean, or a list of these as one line each; null and an empty list are left out, and camelCase is the registry's kebab-case. */
export function pageCommandArgs(name: string, json: string): Record<string, string> {
  let members: unknown;
  try {
    members = JSON.parse(json || "{}");
  } catch {
    members = null;
  }
  if (typeof members !== "object" || members === null || Array.isArray(members)) throw pageReadRefused(`the arguments of ${name} are one JSON object`);
  const scalar = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(members)) {
    if (value === null || (Array.isArray(value) && value.length === 0)) continue;
    const list = Array.isArray(value) ? (value as unknown[]) : null;
    if (list ? !list.every((v) => scalar(v) && !/[\r\n]/.test(String(v))) : !scalar(value)) {
      throw pageReadRefused(`${name}: ${key} is a text, a number, a boolean or a list of these, an item without a line break`);
    }
    out[key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())] = list ? list.map(String).join("\n") : String(value);
  }
  return out;
}

/** The command's run, for the page's thread (or none) and its own yes (said). */
export function pluginCommand(world: World, name: string, args: Record<string, string>, thread: string, said: Upfront): Run {
  return async (yes, signal): Promise<Outcome> => {
    // Held until the caller aborts it (mock/bridge.ts holdCommand).
    if (commandsHeld()) return holdCommand(name, args, signal);
    try {
      const out = await world.invoke(name, Object.assign(create(UiContextSchema, { origin: CallOrigin.PAGE, activeThreadId: thread }), { afterClick: true }), args, upfrontAnswer(yes, said), true, signal);
      if (typeof out === "string") return { result: { message: out } };
      // The command ran: a result over what a page gets says so, so that nobody runs it again for it.
      if (Buffer.byteLength(out.resultJson) > 2 << 20) throw pageReadFailed(`${name} ran, and its result is over the 2 MiB a page gets: the page gets none of it`, "too-large");
      return { result: { message: out.message, dataJson: out.resultJson } };
    } catch (error) {
      if (error instanceof CommandError && error.kind === "notfound" && error.message === `unknown command ${goQuote(name)}`) throw unknown(name);
      if (!(error instanceof ConfirmNeeded)) throw error;
      if (yes || error.command !== name || error.declined || Object.keys(error.args).length) {
        throw pageReadFailed(`${error.command} asks the user first: ${error.text().replaceAll("\n", " ")}`);
      }
      Object.assign(args, error.bind);
      return { question: { title: error.title, message: error.message, detail: error.detail, label: error.confirmLabel, tone: error.tone } };
    }
  };
}
