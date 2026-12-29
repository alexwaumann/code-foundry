/**
 * The files that pages may not read and that the user showed to the plugin's view of one File
 * tab (internal/store/filegrant): by opening one from the window, which the layout service sees
 * for a new tab (api.Layout.WithShown), or with file.show. A grant is that tab's, for the view
 * that draws File tabs then (drawnBy), and its plugin's release. The view's part holds while the
 * setting chooses that view and its plugin is on and the same; the built-in of File tabs reads
 * under any grant of its tab, and what it was shown is its alone. The daemon ends a grant at the
 * change, and when something else takes the file's name; the mock finds it ended when it is
 * asked. Nothing is kept.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { CommandError } from "./errors";
import { pageRefused, pageShowable, resolveReadPath } from "./fsRules";
import { findTab, type State } from "./layoutcore/model";

export interface FileGrantDeps {
  layout: () => State;
  /** The plugins.file_view setting now: "plugin.<name>.<surface>", or "" for none chosen. */
  view: () => string;
  /** Snapshot.DrawnBy: the kind of the surface that draws a File tab of path, chosen being the setting's: "" for none. */
  drawnBy: (chosen: string, path: string) => string;
  /** Snapshot.BuiltInOf: the kind of the built-in of File tabs, "" for none. */
  builtIn: () => string;
  /** A plugin's release as a grant is bound to it (filegrant releaseOf); "" when it is not there or is off. */
  release: (plugin: string) => string;
  /** fsx.RealPath on the mock disk. */
  realOf: (path: string) => string;
  /** Whether there is a file at the path, and no folder. */
  isFile: (path: string) => boolean;
  /** Whether there is anything at the path: a file or a folder. */
  exists: (path: string) => boolean;
}

/** What a page reads under (fsx.Grant): Covers, while the grant holds. */
export interface MockGrant {
  covers: (path: string) => boolean;
}

/** A grant: `moved` once its view no longer draws File tabs, when only the built-in reads under it. */
interface Grant { kind: string; builtIn: boolean; release: string; file: string; real: string; moved: boolean }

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

  /** Floor.ShowablePlace: a file there would be one that the user may show, whatever is there now. */
  showablePlace(path: string): boolean {
    return pageShowable(this.deps.realOf(path));
  }

  /** Store.Show: file.show of `file`, as the window named it to the user. */
  show(tab: string, file: string): void {
    const now = this.fileOf(tab);
    if (now !== undefined && now !== file && this.deps.realOf(now) !== this.deps.realOf(file)) throw new CommandError("notfound", `no such File tab: the tab shows ${now} now`);
    this.showIn(tab);
  }

  /** Store.ShowIn: nothing to grant for a file that pages may read, or while no surface draws File tabs. The place first, then what is there. */
  showIn(tab: string): void {
    const file = this.fileOf(tab);
    if (file === undefined) throw new CommandError("notfound", `no such File tab: ${tab}`);
    const kind = this.deps.drawnBy(this.deps.view(), file), real = this.deps.realOf(file);
    if (!kind || !pageRefused(real)) return;
    const never = () => new ConnectError(`this file is never shown to a plugin's view: ${file}`, Code.PermissionDenied);
    if (!this.showablePlace(file)) throw never();
    if (!this.deps.exists(file)) throw new CommandError("notfound", `there is no such file: ${file}`);
    if (!this.showable(file)) throw never();
    const g: Grant = { kind, builtIn: kind === this.deps.builtIn(), release: this.deps.release(pluginOf(kind)), file, real, moved: false };
    const old = this.current(tab);
    if (old && old.file === g.file && old.real === g.real) {
      // The same grant keeps what was read under it; the built-in reads under any grant of its tab.
      if ((!old.moved && old.kind === g.kind && old.release === g.release) || g.builtIn) return;
    }
    this.byTab.set(tab, g);
  }

  /** Store.Grant: what the page of the surface kind in the tab may read beside what pages may, or undefined. */
  grant(tab: string, kind: string, path: string): MockGrant | undefined {
    const g = tab && kind ? this.current(tab) : undefined;
    if (!g) return undefined;
    const builtIn = kind === this.deps.builtIn();
    if (!builtIn && kind !== g.kind) return undefined;
    const covers = (p: string) => this.current(tab) === g && (builtIn || !g.moved) && this.deps.realOf(p) === g.real;
    return covers(path) ? { covers } : undefined;
  }

  /** The tab's grant, as things are now: ended once the tab shows another file, and its view's part
   * once the setting chooses another view or its plugin is off, updated or gone. */
  private current(tab: string): Grant | undefined {
    const g = this.byTab.get(tab);
    if (!g) return undefined;
    if (this.fileOf(tab) !== g.file) {
      this.byTab.delete(tab);
      return undefined;
    }
    if (!g.builtIn && !g.moved && (this.deps.view() !== g.kind || this.deps.release(pluginOf(g.kind)) !== g.release)) {
      if (!this.deps.builtIn()) {
        this.byTab.delete(tab);
        return undefined;
      }
      g.moved = true;
    }
    return g;
  }

  reset(): void {
    this.byTab.clear();
  }
}
