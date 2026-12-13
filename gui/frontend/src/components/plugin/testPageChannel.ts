import { vi } from "vitest";

// One controllable pair per document. Deliver replies on the transferred
// port, independently of the page's ordinary window message events.
export function testPageChannel() {
  const post = vi.fn<(data: unknown) => void>();
  const port = { postMessage: post, onmessage: null as ((event: MessageEvent) => void) | null };
  class Channel {
    port1 = port;
    port2 = {};
  }
  function receive(type: string, fields: object) {
    port.onmessage?.(new MessageEvent("message", { data: { ...fields, type: "cf:view:" + type } }));
  }
  return { Channel, post, receive };
}
