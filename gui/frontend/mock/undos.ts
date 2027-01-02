/**
 * The undos (internal/store/undo): what a change took, kept for ten minutes so that undo.run puts
 * it back. A record holds its way back as a function here, where the daemon holds parts and the
 * verbs that put each back (Command.Undo). Who may use one as internal/store/undo has it; whose a
 * call's is in mock/undoCaller.ts.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import type { UndoEventSchema } from "../src/gen/codefoundry/v1/undo_pb";
import type { UndoItem, UndoStands } from "../src/pagelib/operations";
import { Hub } from "./hub";

/** undo.For. */
const FOR_MS = 10 * 60_000;

/** The user's principal, who may use every undo (undo.User). */
export const USER = "user";

/** undo.Class, and what taking it back does not put back (UndoPlan.Loses); an exact one loses nothing. */
export interface UndoHow {
  class?: "exact" | "compensating" | "retry";
  loses?: string;
  /** For one that lasts as long as what it puts back (Undo.For below 0): where that stands now. */
  stands?: () => Standing;
}

interface MockUndo extends UndoHow {
  id: string;
  command: string;
  principal: string;
  label: string;
  createdAt: number;
  /** Puts the change back; what it says is what it left as it is, for each part. */
  back: () => Promise<{ done: string[]; refused: { part: string; code: string; error: string }[] }>;
}

/** A record as the registry shows it in a thread: its expiry absent for a lasting one. */
export interface RecordedUndo {
  id: string;
  command: string;
  principal: string;
  label: string;
  loses?: string;
  createdAt: number;
  expiresAt?: number;
}

/** undo.Standing: where what a lasting undo took stands, and why ("" as left). */
export interface Standing {
  stands: UndoStands;
  why: string;
}

/** undo.May. */
const may = (by: string, principal: string) => by !== "" && (by === USER || by === principal);

export class MockUndos {
  private live: MockUndo[] = [];
  private n = 0;
  /** Where each lasting undo stood at the last recheck, by id. */
  private seen = new Map<string, string>();
  readonly changes = new Hub<string>();
  /** Registry.showChange: told of each record (mock/undoLines.ts). */
  onRecord: (u: RecordedUndo) => void = () => {};

  /** publish: the events stream's undo source, which gets event() per change (api/undo_events.go). */
  constructor(private readonly publish: (e: MessageInitShape<typeof UndoEventSchema>) => void = () => {}, private readonly now: () => number = Date.now) {}

  reset(): void {
    this.live = [];
    this.seen.clear();
    this.changed("");
  }

  /** The undo source's event: every undo the user may use, the newest first (UndoToProto). A lasting one says where what it took stands. */
  event(): MessageInitShape<typeof UndoEventSchema> {
    return {
      undos: this.usable().map((u) => {
        const s = u.stands?.();
        return {
          id: u.id, label: u.label, action: "Undo", command: u.command, class: u.class ?? "exact", ...(u.loses && { loses: u.loses }), createdAt: timestampFromMs(u.createdAt),
          ...(s ? { stands: s.stands, why: s.why } : { expiresAt: timestampFromMs(u.createdAt + FOR_MS) }),
        };
      }),
    };
  }

  private changed(id: string): void {
    this.changes.publish(id);
    this.publish(this.event());
  }

  /**
   * Records a change of command for principal, and returns its undo as the answer carries it (pageapi.Undo); undefined for a caller that gets none.
   * With how.stands, it has no expiry: it lasts as long as what it puts back, and undo.list says where that stands.
   */
  record(principal: string, command: string, label: string, back: MockUndo["back"], how: UndoHow = {}): string | undefined {
    if (!principal) return undefined;
    const id = "u-" + (++this.n).toString(16).padStart(12, "0");
    const u: MockUndo = { id, command, principal, label, createdAt: this.now(), back, ...how };
    this.live.unshift(u);
    this.changed(id);
    this.onRecord({ id, command, principal, label, createdAt: u.createdAt, ...(u.loses && { loses: u.loses }), ...(!u.stands && { expiresAt: u.createdAt + FOR_MS }) });
    return JSON.stringify(this.envelope(u));
  }

  /** undo.list as by sees it: the undos it may use, the newest first. A lasting one says where what it took stands. */
  items(by: string): UndoItem[] {
    return this.usable()
      .filter((u) => may(by, u.principal))
      .map((u) => {
        const s = u.stands?.();
        return { ...this.envelope(u), command: u.command, createdAt: new Date(u.createdAt).toISOString(), ...(s && { stands: s.stands, ...(s.why && { why: s.why }) }) };
      });
  }

  /**
   * undo.Manager.Recheck, after a change to what lasting undos take: announces those whose standing
   * changed. The daemon's sweep ends one that is gone within a minute; here it stays listed as gone.
   */
  recheck(): void {
    const seen = new Map<string, string>();
    for (const u of this.live) {
      const s = u.stands?.();
      if (!s) continue;
      const key = `${s.stands} ${s.why}`;
      seen.set(u.id, key);
      if (this.seen.get(u.id) !== key) this.changed(u.id);
    }
    this.seen = seen;
  }

  /** Takes the undo id for by, once: undefined when there is none that by may use. */
  take(id: string, by: string): MockUndo | undefined {
    const u = this.usable().find((x) => x.id === id && may(by, x.principal));
    if (!u) return undefined;
    this.live = this.live.filter((x) => x !== u);
    this.changed(id);
    return u;
  }

  /** End: u live again, as undo.run leaves one that keeps a part for another run. */
  keep(u: MockUndo): void {
    this.live = [u, ...this.live.filter((x) => x !== u)].sort((a, b) => b.createdAt - a.createdAt);
    this.changed(u.id);
  }

  private usable(): MockUndo[] {
    const now = this.now();
    return this.live.filter((u) => u.stands || u.createdAt + FOR_MS > now);
  }

  private envelope(u: MockUndo) {
    return { undoId: u.id, class: u.class ?? ("exact" as const), action: "Undo", label: u.label, ...(u.loses && { loses: u.loses }), ...(!u.stands && { expiresAt: new Date(u.createdAt + FOR_MS).toISOString() }) };
  }
}
