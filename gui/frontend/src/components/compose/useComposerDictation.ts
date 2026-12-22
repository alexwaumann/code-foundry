import { useEffect, useId, useLayoutEffect, useRef, type RefObject } from "react";
import {
  flushDictationIn,
  micAvailability,
  registerDictationTarget,
  stopDictationIn,
  useDictationSettingOn,
  useDictationStore,
  useHoldDictation,
  type DictationPhase,
  type MicAvailability,
} from "@/stores/dictation";

/** One composer's dictation: what its mic shows, and the hooks its prompt and Send use. */
export interface ComposerDictation {
  clientId: string;
  availability: MicAvailability;
  /** This composer's session phase; null while another composer (or nobody) dictates. */
  phase: DictationPhase | null;
  /** Starting or listening here: the placeholder says "Listening…". */
  listening: boolean;
  /** Escape in the prompt: stops this composer's dictation; true when it did. */
  onEscape: () => boolean;
  /** Send: waits for the last phrase when this composer dictates (resolves at once otherwise). */
  flush: () => Promise<void>;
}

/**
 * A composer's dictation (docs/notes/dictation-4-gui.md): holds the snapshot while
 * dictation is on, registers the composer for phrases and dictation.toggle, and shows the marker in
 * the prompt while it listens. `insert` puts a phrase at the caret; `setMarker` shows the
 * dot where the next one lands. `primary`: a pane's own composer, which takes dictation without the
 * keyboard when the keyboard is in something of its thread (stores/dictation contextComposer).
 * `clientKey` (default `draftKey`) names the session's client, and a change of it stops the session,
 * so a composer whose draft key changes under it (the New thread composer's draft starting) passes
 * a constant one.
 */
export function useComposerDictation({
  draftKey,
  clientKey,
  rootRef,
  primary,
  threadId,
  projectId,
  insert,
  setMarker,
}: {
  draftKey: string;
  /** What the client id is built from, when not the draft key; must not change while dictating. */
  clientKey?: string;
  rootRef: RefObject<HTMLElement | null>;
  primary: boolean;
  /** The thread the composer writes to, so dictation finds it from that thread's terminal or diff. */
  threadId?: string;
  /** The project its thread will be in, for a composer that has no thread yet: dictation expects its names. */
  projectId?: string;
  insert: (text: string) => void;
  setMarker?: (on: boolean) => void;
}): ComposerDictation {
  const id = useId();
  const clientId = `${clientKey ?? draftKey}@${id}`;
  const on = useDictationSettingOn();
  useHoldDictation(on);
  const availability = useDictationStore((s) => (on ? micAvailability(s.snapshot) : "hidden"));
  const phase = useDictationStore((s) => (s.active?.clientId === clientId ? s.active.phase : null));
  const cb = useRef({ insert, setMarker, projectId });
  useLayoutEffect(() => {
    cb.current = { insert, setMarker, projectId };
  });

  useEffect(
    () =>
      registerDictationTarget({
        clientId,
        root: () => rootRef.current,
        primary,
        ...(threadId ? { threadId } : {}),
        // Read when a session starts: picking another project must not register again, which stops one.
        get projectId() {
          return cb.current.projectId;
        },
        insert: (t) => {
          cb.current.insert(t);
        },
      }),
    [clientId, primary, threadId, rootRef],
  );

  const listening = phase === "starting" || phase === "listening";
  useEffect(() => {
    cb.current.setMarker?.(phase === "listening");
  }, [phase]);

  return {
    clientId,
    availability,
    phase,
    listening,
    onEscape: () => stopDictationIn(clientId),
    flush: () => flushDictationIn(clientId),
  };
}
