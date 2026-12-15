import { vi } from "vitest";

// One controllable pair per document. Deliver replies on the transferred
// port, independently of the page's ordinary window message events.
export function testPageChannel() {
  const post = vi.fn<(data: unknown) => void>();
  // Each message with the target that it names. Most tests have one, so `post` leaves it out.
  const named: Record<string, unknown>[] = [];
  function postMessage({ instance, ...rest }: Record<string, unknown>) {
    named.push({ ...rest, instance });
    post(rest);
  }
  const port = { postMessage, onmessage: null as ((event: MessageEvent) => void) | null };
  let connected = false;
  class Channel {
    port1: object = port;
    port2: object = {};
    constructor() {
      // The client's own, after the one to its host, are real: it gives itself a task.
      if (connected) return new MessageChannel();
      connected = true;
    }
  }
  function receive(type: string, fields: object) {
    port.onmessage?.(new MessageEvent("message", { data: { ...fields, type: "cf:view:" + type } }));
  }
  return { Channel, post, named, receive };
}
