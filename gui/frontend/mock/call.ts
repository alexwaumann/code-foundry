/**
 * A call as a person writes it (internal/command call.go): the command's name, the positional
 * args as words, then the flags. It names a row's keybinding in the settings.
 */
import { ArgType } from "../src/gen/codefoundry/v1/command_pb";
import type { ArgDef, CmdDef, RowDef } from "./command";

type Word = Pick<ArgDef, "positional" | "id" | "enumValues"> & { given: boolean };

/** command.TakesWord: the index of the arg that a bare word is for. */
function takesWord(args: Word[], word: string): number {
  const next = args.findIndex((a) => a.positional && !a.given);
  if (next < 0 || !args[next]?.id) return next;
  const choice = args.findIndex((a, i) => i > next && a.positional && !a.given && a.enumValues?.includes(word));
  return choice < 0 ? next : choice;
}

const words = (specs: ArgDef[]): Word[] => specs.map((s) => ({ positional: s.positional, id: s.id, enumValues: s.enumValues, given: false }));

const quoteWord = (v: string): string => (v !== "" && !/[ \t\n\\'"]/.test(v) ? v : `'${v.replaceAll("'", `'\\''`)}'`);

/** command.CallName. */
export const callName = (call: string): string => call.trim().split(" ", 1)[0] ?? "";

/** command.FormatCall. */
export function formatCall(name: string, specs: ArgDef[], args: Readonly<Record<string, string>>): string {
  const w = words(specs);
  const out = [name];
  const flags: string[] = [];
  specs.forEach((s, i) => {
    const v = args[s.name];
    const word = w[i];
    if (v === undefined || !word) return;
    if (!v.startsWith("-") && takesWord(w, v) === i) out.push(quoteWord(v));
    else if (s.type === ArgType.BOOL) flags.push(v === "true" ? `--${s.name}` : `--${s.name}=${v}`);
    else flags.push(`--${s.name}`, quoteWord(v));
    word.given = true;
  });
  return [...out, ...flags].join(" ");
}

/** command.ParseCall for what a settings file has (no quoted words): the args, or undefined when it does not read. */
function parseCall(specs: ArgDef[], call: string): Record<string, string> | undefined {
  const w = words(specs);
  const args: Record<string, string> = {};
  const tokens = call.trim().split(/\s+/).slice(1);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? "";
    let at: number;
    let v: string | undefined = tok;
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      at = specs.findIndex((s) => s.name === tok.slice(2, eq < 0 ? undefined : eq));
      if (eq >= 0) v = tok.slice(eq + 1);
      else v = specs[at]?.type === ArgType.BOOL ? "true" : tokens[++i];
    } else at = takesWord(w, tok);
    const spec = specs[at];
    const word = w[at];
    if (!spec || !word || v === undefined || v === "" || word.given) return undefined;
    if (spec.type === ArgType.ENUM && !spec.enumValues?.includes(v)) return undefined;
    args[spec.name] = v;
    word.given = true;
  }
  return args;
}

/** settings.sameCall: call in the one spelling, or as it is when no command reads it. */
export function sameCall(cmd: CmdDef | undefined, call: string): string {
  if (!cmd || cmd.name === call) return call;
  const args = parseCall(cmd.args, call);
  return args ? formatCall(cmd.name, cmd.args, args) : call;
}

/** Command.titleFor: the title of the row that says most about a call with these args, else the command's. */
export function titleFor(title: string, rows: readonly RowDef[] | undefined, given: ReadonlySet<string>, args: Readonly<Record<string, string>>): string {
  let most = 0;
  for (const r of rows ?? []) {
    const entries = Object.entries(r.args);
    if (entries.length > most && entries.every(([k, v]) => given.has(k) && args[k] === v)) {
      title = r.title;
      most = entries.length;
    }
  }
  return title;
}
