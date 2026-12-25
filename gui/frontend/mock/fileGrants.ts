/**
 * The files that pages may not read and that the user showed to the plugin's view of one File
 * tab (internal/store/filegrant): by opening one from the window, which the layout service sees
 * for a new tab (api.Layout.WithShown), or with file.show. A grant is that tab's, for the view
 * chosen for File tabs and the plugin's release, and it holds while all three are as they were.
 * The daemon ends one at the change; the mock finds it ended when it is asked. Nothing is kept.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CommandError } from "./errors";
import { pageRefused, pageShowable, resolveReadPath } from "./fsRules";
import { findTab, type State } from "./layoutcore/model";

export interface FileGrantDeps {
  layout: () => State;
  /** The plugins.file_view setting now: "plugin.<name>.<surface>", or "" for the app's own. */
  view: () => string;
  /** A plugin's release as a grant is bound to it (filegrant releaseOf); "" when it is not there or is off. */
  release: (plugin: string) => string;
  /** fsx.RealPath on the mock disk. */
  realOf: (path: string) => string;
  /** Whether there is a file at the path, and no folder. */
  isFile: (path: string) => boolean;
}

/** What a page reads under (fsx.Grant): Covers, while the grant holds. */
export interface MockGrant {
  covers: (path: string) => boolean;
}

interface Grant { kind: string; release: string; file: string; real: string }

/** The plugin of a surface kind ("plugin.<name>.<surface>"), or "". */
const pluginOf = (kind: string) => (/^plugin\.([^.]+)\.[^.]+$/.exec(kind)?.[1] ?? "");

export class FileGrants {
  private byTab = new Map<string, Grant>();

  constructor(private readonly deps: FileGrantDeps) {}

  /** The file that a File tab shows (fileOf); undefined for none. */
  private fileOf(tab: string): string | undefined {
    const t = findTab(this.deps.layout(), tab)?.tab;
    if (t?.kind !== "file" || !t.params?.path) return undefined;
    try {
      return resolveReadPath(t.params.base ?? "", t.params.path);
    } catch {
      return undefined;
    }
  }

  /** Floor.Showable: a file is there, and the user may show it. */
  showable(path: string): boolean {
    return this.deps.isFile(path) && pageShowable(this.deps.realOf(path));
  }

  /** Store.Show: file.show of `file`, as the window named it to the user. */
  show(tab: string, file: string): void {
    const now = this.fileOf(tab);
    if (now !== undefined && now !== file && this.deps.realOf(now) !== this.deps.realOf(file)) throw new CommandError("notfound", `no such File tab: the tab shows ${now} now`);
    this.showIn(tab);
  }

  /** Store.ShowIn: nothing to grant for a file that pages may read, or while the app's own view draws File tabs. */
  showIn(tab: string): void {
    const file = this.fileOf(tab);
    if (file === undefined) throw new CommandError("notfound", `no such File tab: ${tab}`);
    const kind = this.deps.view(), plugin = pluginOf(kind), real = this.deps.realOf(file);
    if (!plugin || !pageRefused(real)) return;
    const release = this.deps.release(plugin);
    if (!release) return;
    if (!this.showable(file)) throw new ConnectError(`this file is never shown to a plugin's view: ${file}`, Code.PermissionDenied);
    this.byTab.set(tab, { kind, release, file, real });
  }

  /** Store.Grant: what the page of the surface kind in the tab may read beside what pages may, or undefined. */
  grant(tab: string, kind: string, path: string): MockGrant | undefined {
    const g = tab ? this.byTab.get(tab) : undefined;
    if (!g || g.kind !== kind || !this.holds(tab, g)) return undefined;
    const covers = (p: string) => this.byTab.get(tab) === g && this.holds(tab, g) && this.deps.realOf(p) === g.real;
    return covers(path) ? { covers } : undefined;
  }

  /** Whether the tab, the view and the plugin are as the grant was made for: one that is not is over. */
  private holds(tab: string, g: Grant): boolean {
    if (this.fileOf(tab) === g.file && this.deps.view() === g.kind && this.deps.release(pluginOf(g.kind)) === g.release) return true;
    if (this.byTab.get(tab) === g) this.byTab.delete(tab);
    return false;
  }

  reset(): void {
    this.byTab.clear();
  }
}
