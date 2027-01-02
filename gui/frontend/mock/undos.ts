/**
 * The undos (internal/store/undo): what a change took, kept for ten minutes so that undo.run puts
 * it back. A record holds its way back as a function here, where the daemon holds parts and the
 * verbs that put each back (Command.Undo). Who may use one as internal/store/undo has it; whose a
 * call's is in mock/undoCaller.ts.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import type { UndoEventSchema } from "../src/gen/codefoundry/v1/undo_pb";
import type { UndoItem } from "../src/pagelib/operations";
import { Hub } from "./hub";

/** undo.For. */
const FOR_MS = 10 * 60_000;

/** The user's principal, who may use every undo (undo.User). */
export const USER = "user";

interface MockUndo {
  id: string;
  command: string;
  principal: string;
  label: string;
  createdAt: number;
  /** Puts the change back; what it says is what it left as it is, for each part. */
  back: () => Promise<{ done: string[]; refused: { part: string; code: string; error: string }[] }>;
}

/** undo.May. */
const may = (by: string, principal: string) => by !== "" && (by === USER || by === principal);

export class MockUndos {
  private live: MockUndo[] = [];
  private n = 0;
  readonly changes = new Hub<string>();

  /** publish: the events stream's undo source, which gets event() per change (api/undo_events.go). */
  constructor(private readonly publish: (e: MessageInitShape<typeof UndoEventSchema>) => void = () => {}, private readonly now: () => number = Date.now) {}

  reset(): void {
    this.live = [];
    this.changed("");
  }

  /** The undo source's event: every undo the user may use, the newest first (UndoToProto). */
  event(): MessageInitShape<typeof UndoEventSchema> {
    return {
      undos: this.usable().map((u) => ({ id: u.id, label: u.label, action: "Undo", command: u.command, class: "exact", expiresAt: timestampFromMs(u.createdAt + FOR_MS), createdAt: timestampFromMs(u.createdAt) })),
    };
  }

  private changed(id: string): void {
    this.changes.publish(id);
    this.publish(this.event());
  }

  /** Records a change of command for principal, and returns its undo as the answer carries it (pageapi.Undo); undefined for a caller that gets none. */
  record(principal: string, command: string, label: string, back: MockUndo["back"]): string | undefined {
    if (!principal) return undefined;
    const id = "u-" + (++this.n).toString(16).padStart(12, "0");
    const u: MockUndo = { id, command, principal, label, createdAt: this.now(), back };
    this.live.unshift(u);
    this.changed(id);
    return JSON.stringify(this.envelope(u));
  }

  /** undo.list as by sees it: the undos it may use, the newest first. */
  items(by: string): UndoItem[] {
    return this.usable().filter((u) => may(by, u.principal)).map((u) => ({ ...this.envelope(u), command: u.command, createdAt: new Date(u.createdAt).toISOString() }));
  }

  /** Takes the undo id for by, once: undefined when there is none that by may use. */
  take(id: string, by: string): MockUndo | undefined {
    const u = this.usable().find((x) => x.id === id && may(by, x.principal));
    if (!u) return undefined;
    this.live = this.live.filter((x) => x !== u);
    this.changed(id);
    return u;
  }

  private usable(): MockUndo[] {
    const now = this.now();
    return this.live.filter((u) => u.createdAt + FOR_MS > now);
  }

  private envelope(u: MockUndo) {
    return { undoId: u.id, class: "exact" as const, action: "Undo", label: u.label, expiresAt: new Date(u.createdAt + FOR_MS).toISOString() };
  }
}
