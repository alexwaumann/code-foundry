/**
 * The GUI clients holding an EventService.Watch stream, with whether each one's window is
 * visible and focused: internal/api/events_clients.go's Clients and internal/presence. It
 * counts the app windows an intent can show something in (EmitResult.windows) and decides
 * whether the user is looking at the app (attended: visible and focused). CLI and
 * unspecified clients are not counted.
 */
import { Hub } from "./hub";

/** presence.Client. */
export interface ClientState {
  visible: boolean;
  focused: boolean;
}

/** presence.Kind. */
export type PresenceKind = "none" | "background" | "foreground";

/** presence.State. */
export interface Presence {
  kind: PresenceKind;
  attended: boolean;
}

/** presence.Of. */
function presenceOf(all: ClientState[]): Presence {
  if (all.length === 0) return { kind: "none", attended: false };
  const s: Presence = { kind: "background", attended: false };
  for (const c of all) {
    if (!c.visible) continue;
    s.kind = "foreground";
    if (c.focused) s.attended = true;
  }
  return s;
}

export class MockClients {
  /** Every change of the clients, a window's count or state (Clients.OnChange): app.status follows it. */
  readonly changes = new Hub<null>();
  private readonly byId = new Map<string, { state: ClientState; focusedAt: number }>();
  /** The times a window became focused, for front. */
  private focused = 0;
  private readonly anon = new Set<{ state: ClientState; focusedAt: number }>();
  private current: Presence = { kind: "none", attended: false };
  private readonly subs = new Set<(from: Presence, to: Presence) => void>();

  /** `onChange`, when given, is subscribed from the start (the daemon's presence subscribers). */
  constructor(onChange?: (from: Presence, to: Presence) => void) {
    if (onChange) this.subs.add(onChange);
  }

  /** Windows: the GUI streams joined now, one per open window. */
  windows(): number {
    return this.byId.size + this.anon.size;
  }

  presence(): Presence {
    return { ...this.current };
  }

  /** Visible: the client with this id holds a stream and reports its window visible. */
  visible(id: string): boolean {
    return id !== "" && (this.byId.get(id)?.state.visible ?? false);
  }

  /**
   * Front: the ids of the windows with a stream, the one the user is at first (focused and
   * visible, then visible, then the rest), each rank by when it was last focused.
   */
  front(): string[] {
    const rank = (c: ClientState) => (c.visible && c.focused ? 2 : c.visible ? 1 : 0);
    return [...this.byId.entries()]
      .sort(([a, ga], [b, gb]) => rank(gb.state) - rank(ga.state) || gb.focusedAt - ga.focusedAt || (a < b ? -1 : a > b ? 1 : 0))
      .map(([id]) => id);
  }

  /** Subscribe: fn runs after each change of the presence, in order. */
  subscribe(fn: (from: Presence, to: Presence) => void): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }

  /** Join: a GUI stream; a second one with the same id replaces the first. Returns its leave. */
  join(id: string, state: ClientState): () => void {
    const g = { state: { ...state }, focusedAt: state.focused ? ++this.focused : 0 };
    this.change(() => {
      if (id === "") this.anon.add(g);
      else this.byId.set(id, g);
    });
    return () => {
      this.change(() => {
        if (id === "") this.anon.delete(g);
        else if (this.byId.get(id) === g) this.byId.delete(id);
      });
    };
  }

  /** SetState: false when no open stream has that id. */
  setState(id: string, state: ClientState): boolean {
    let ok = false;
    this.change(() => {
      const g = id === "" ? undefined : this.byId.get(id);
      if (g) {
        if (state.focused && !g.state.focused) g.focusedAt = ++this.focused;
        g.state = { ...state };
        ok = true;
      }
    });
    return ok;
  }

  /** Drops every client, as a daemon restart does (their streams end). */
  reset(): void {
    this.change(() => {
      this.byId.clear();
      this.anon.clear();
    });
  }

  private change(fn: () => void): void {
    fn();
    this.changes.publish(null);
    const to = presenceOf([...this.byId.values(), ...this.anon].map((g) => g.state));
    const from = this.current;
    this.current = to;
    if (from.kind === to.kind && from.attended === to.attended) return;
    for (const s of [...this.subs]) s(from, to);
  }
}
