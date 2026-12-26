import { act } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
import { testPageChannel } from "../components/plugin/testPageChannel";
import { pageClient } from "../components/plugin/pageCalls";

/** The client's `setTimeout`. What it still waits for goes with the test: a page's timers go with
 * its document, and one that fires after the last test finds no DOM. */
function ownTimeouts() {
  const timers: ReturnType<typeof setTimeout>[] = [];
  onTestFinished(() => { timers.forEach(clearTimeout); });
  return (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const timer = setTimeout(run, ms, ...args);
    timers.push(timer);
    return timer;
  };
}

/** The SDK over the injected client, with the shell's end of its port in the test's hands. */
export async function loadSDK() {
  vi.resetModules();
  const { Channel, post, named, receive } = testPageChannel();
  const connect = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const page = new EventTarget();
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "addEventListener", "removeEventListener", "setTimeout", pageClient) as (...args: unknown[]) => void;
  run(window, Channel, page.addEventListener.bind(page), page.removeEventListener.bind(page), ownTimeouts());
  expect(connect).toHaveBeenCalledWith("cf:view:connect", "*", [expect.any(Object)]);
  function deliver(type: string, fields: object) {
    act(() => { receive(type, fields); });
  }
  type Sent = { type: string } & Record<string, unknown>;
  // "watch": each watch of the lists that the page sent (cf:view:watchResources), in order.
  const sent = (type: string) => post.mock.calls.flatMap(([m]): Sent[] => {
    const msg = m as Sent;
    if (type === "watch") return msg.type === "cf:view:watchResources" ? (msg.watches as Record<string, unknown>[]).map((w) => ({ type: "watch", ...w })) : [];
    return msg.type === "cf:view:" + type ? [msg] : [];
  });
  return { post, named, deliver, sent, counts: (type: string) => sent(type).length, page, ...await import("./view") };
}
