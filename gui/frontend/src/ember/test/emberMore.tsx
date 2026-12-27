import { EmberMore } from "@/ember/components/EmberMore";
import type { EmberMemoryEntry } from "@/ember/lib/emberMemory";

/** Ember's header ⋯ menu (Requests, Memory, Activity) as the pane draws it. */
export function More({ threadId, remember = null, clear = () => {} }: { threadId: string; remember?: EmberMemoryEntry | null; clear?: () => void }) {
  return <EmberMore threadId={threadId} className="" remember={remember} clearRemember={clear} />;
}
