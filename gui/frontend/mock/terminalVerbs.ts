/**
 * tab.rename and tab.auto-name (internal/command commands_tab.go) over the mock's layout. Each
 * answers the JSON its Go command answers. The terminal verbs are mock/terminalCommands.ts's.
 */
import { ArgType, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { CommandError } from "./errors";
import { layoutRpcError, panes, type MockLayout, type Op, type Result, type State, type Tab } from "./layout";

interface Arg {
  name: string;
  type: ArgType;
  required: boolean;
  description: string;
  positional?: boolean;
}

interface Out {
  message: string;
  resultJson: string;
}

interface Entry {
  cmd: { name: string; title: string; category: string; description: string; keybindings: string[]; args: Arg[]; noPalette?: boolean };
  when: (ctx: UiContext | undefined) => boolean;
  run: (ctx: UiContext | undefined, args: Record<string, string>) => Promise<Out>;
}

/** What the verbs need of the world (mock/world.ts). */
export interface TerminalVerbsWorld {
  readonly layout: MockLayout;
}

const arg = (name: string, type: ArgType, description: string, extra: Partial<Arg> = {}): Arg => ({ name, type, required: false, description, ...extra });

function refuse(message: string): never {
  throw new CommandError("invalid", message);
}

/** The current space's focused tab. */
function focusedTab(st: State): Tab | undefined {
  const sp = st.spaces.find((s) => s.id === st.current_space);
  const pane = panes(sp?.root).find((p) => p.id === sp?.focus);
  return pane?.tabs?.find((t) => t.id === pane.active);
}

export function terminalShellCommands(world: TerminalVerbsWorld): Entry[] {
  const L = world.layout;
  const always = () => true;
  const apply = (op: Op): { rev: number; result: Result; changed: boolean } => {
    const before = L.rev;
    try {
      const out = L.apply(op);
      return { ...out, changed: out.rev !== before };
    } catch (err) {
      throw layoutRpcError(err) as Error;
    }
  };
  const ok = (message: string, json: unknown): Promise<Out> => Promise.resolve({ message, resultJson: JSON.stringify(json) });
  return [
    {
      cmd: {
        name: "tab.rename",
        title: "Rename Tab",
        category: "Layout",
        description: "Rename a tab (default: the focused tab): a thread's tab renames the thread, a terminal's takes a name of its own; --auto goes back to the automatic name.",
        keybindings: ["cmd+r"],
        args: [arg("tab", ArgType.STRING, "The tab", { positional: true }), arg("name", ArgType.STRING, "The name"), arg("auto", ArgType.BOOL, "Go back to the automatic name")],
      },
      when: always,
      run: (_c, a) => {
        if (a.auto === "true" && a.name) refuse("invalid argument: auto: --auto and --name together");
        const tab = a.tab || focusedTab(L.state())?.id || "";
        const c = apply({ op: "rename_tab", tab, name: a.auto === "true" ? "" : (a.name ?? "") });
        return ok(`renamed tab ${tab}`, { rev: c.rev, changed: c.changed, ...c.result });
      },
    },
    {
      // internal/command commands_tab.go tab.auto-name. The mock renames terminal tabs only; a thread's name is the daemon's.
      cmd: {
        name: "tab.auto-name",
        title: "Name Tab Automatically",
        category: "Layout",
        description: "Give a tab its automatic name again (default: the focused tab): a thread's is generated again, a terminal's tab drops its own name.",
        keybindings: ["cmd+shift+r"],
        args: [arg("tab", ArgType.STRING, "The tab", { positional: true })],
      },
      when: always,
      run: (_c, a) => {
        const tab = a.tab || focusedTab(L.state())?.id || "";
        const c = apply({ op: "rename_tab", tab, name: "" });
        return ok(`tab ${tab} goes by its automatic name`, { rev: c.rev, changed: c.changed, ...c.result });
      },
    },
  ];
}
