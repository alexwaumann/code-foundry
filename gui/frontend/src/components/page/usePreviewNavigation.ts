import { useState } from "react";

// The original page's controls must not appear to authorize a linked
// document. Reset the navigation when the host replaces the original.
export function usePreviewNavigation(documentId: string | undefined, revision: string) {
  const [entry, setEntry] = useState<{ documentId: string | undefined; revision: string; url: string } | null>(null);
  if (entry && (entry.documentId !== documentId || entry.revision !== revision)) setEntry(null);
  return { linked: entry?.url ?? "", follow: (url: string) => { setEntry(url ? { documentId, revision, url } : null); } };
}
