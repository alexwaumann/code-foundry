import type { Bridge } from "./bridge";

// The injected client predates this SDK. Existing vanilla subscribers receive
// model changes only, while React also observes local preference writes.
function injected(): Bridge {
  const bridge = (window as Window & { cfView?: Bridge }).cfView;
  if (!bridge) throw new Error("@cf/view requires a Code Foundry plugin page");
  return bridge;
}
export const client = injected();

/** A base64 text's bytes. */
export function bytes(base64: string) {
  const raw = atob(base64);
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}
