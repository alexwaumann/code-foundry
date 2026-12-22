import { EmberMore } from "@/components/ember/EmberMore";
import type { EmberMemoryEntry } from "@/lib/emberMemory";

/** Ember's header ⋯ menu (Requests, Memory, Activity) as the pane draws it. */
export function More({ threadId, remember = null, clear = () => {} }: { threadId: string; remember?: EmberMemoryEntry | null; clear?: () => void }) {
  return <EmberMore threadId={threadId} className="" remember={remember} clearRemember={clear} />;
}
