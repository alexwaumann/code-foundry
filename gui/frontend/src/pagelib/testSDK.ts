import { act } from "@testing-library/react";
import { expect, vi } from "vitest";
import { testPageChannel } from "../components/plugin/testPageChannel";
import clientScript from "../components/plugin/pageClient.js?raw";

/** The SDK over the injected client, with the shell's end of its port in the test's hands. */
export async function loadSDK() {
  vi.resetModules();
  const { Channel, post, named, receive } = testPageChannel();
  const connect = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const page = new EventTarget();
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "addEventListener", "removeEventListener", clientScript) as (...args: unknown[]) => void;
  run(window, Channel, page.addEventListener.bind(page), page.removeEventListener.bind(page));
  expect(connect).toHaveBeenCalledWith("cf:view:connect", "*", [expect.any(Object)]);
  function deliver(type: string, fields: object) {
    act(() => { receive(type, fields); });
  }
  const sent = (type: string) => post.mock.calls.map(([msg]) => msg as { type: string } & Record<string, unknown>).filter((msg) => msg.type === "cf:view:" + type);
  return { post, named, deliver, sent, counts: (type: string) => sent(type).length, page, ...await import("./view") };
}
