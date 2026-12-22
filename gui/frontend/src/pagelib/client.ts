import { injected } from "./bridge";

// Vanilla subscribers hear of model changes only, while React also observes the page's own writes.
export const { view: client, sdk } = injected();

/** A base64 text's bytes. */
export function bytes(base64: string) {
  const raw = atob(base64);
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}
