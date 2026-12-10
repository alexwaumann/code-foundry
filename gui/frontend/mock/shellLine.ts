/**
 * A line typed at the mock shell's prompt, as zsh runs it and the daemon's process table
 * sees it (internal/store/terminal/facts.go): echo, true, false and : are builtins (output,
 * no process), sleep N is a process in the foreground for N seconds (Terminal.foreground,
 * then last_command once it ends), anything else is not found (no process: neither).
 * Commands are plain words and quotes joined by ;, && and ||.
 */

/** One moment of the line: output, and the foreground job from then on ("" for the shell). */
export interface ShellStep {
  at: number;
  text?: string;
  foreground?: string;
}

/** The line's steps in time order, and when the prompt comes back. */
export function shellLine(line: string): { steps: ShellStep[]; end: number } {
  const steps: ShellStep[] = [];
  let at = 0;
  let code = 0;
  const parts = line.trim().split(/\s*(;|&&|\|\|)\s*/);
  for (let i = 0; i < parts.length; i += 2) {
    const op = i === 0 ? ";" : parts[i - 1];
    const words = (parts[i] ?? "").match(/(?:'[^']*'|"[^"]*"|[^\s'"]+)+/g)?.map((w) => w.replace(/'([^']*)'|"([^"]*)"/g, "$1$2")) ?? [];
    if (words.length === 0 || (op === "&&" && code !== 0) || (op === "||" && code === 0)) continue;
    const [name = "", ...rest] = words;
    if (name === "echo") {
      steps.push({ at, text: `${rest.join(" ")}\r\n` });
      code = 0;
    } else if (name === "true" || name === ":") code = 0;
    else if (name === "false") code = 1;
    else if (name === "sleep" && rest.length === 1 && /^\d+(\.\d+)?$/.test(rest[0] ?? "")) {
      steps.push({ at, foreground: words.join(" ") });
      at += Number(rest[0]) * 1000;
      steps.push({ at, foreground: "" });
      code = 0;
    } else {
      steps.push({ at, text: `zsh: command not found: ${name}\r\n` });
      code = 127;
    }
  }
  return { steps, end: at };
}
