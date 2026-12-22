/** Whether a page of ours runs in the Wails host, and not in a browser (lib/title.ts reads it the same way). */
export function inHost(): boolean {
  const w = window as { _wails?: { environment?: unknown }; webkit?: { messageHandlers?: Record<string, unknown> } };
  return Boolean(w._wails?.environment) || Boolean(w.webkit?.messageHandlers?.external);
}
