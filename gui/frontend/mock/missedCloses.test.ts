// @vitest-environment node
import { expect, it, vi } from "vitest";
import { World } from "./world";

/** internal/api window_missed_test.go: a window that was away when its dialog closed hears it again when it comes back, once. */
it("sends a window that comes back the closes it missed", async () => {
  const world = new World();
  const got: string[] = [];
  const watching = new AbortController();
  void (async () => {
    for await (const i of world.intents.subscribe(watching.signal)) {
      if (i.intent?.case === "showView" && i.intent.value.name === "dialog.close") got.push(i.intent.value.params?.id ?? "");
    }
  })().catch(() => undefined);
  const other = world.clients.join("w2", { visible: true, focused: false });
  world.clients.join("w1", { visible: true, focused: true })();
  const close = (id: string, window: string) => world.emit({ intent: { case: "showView", value: { name: "dialog.close", params: { id, window, said: "closed while away" } } } });
  close("d1", "w1");
  close("d2", "w2");
  await vi.waitFor(() => { expect(got).toEqual(["d1", "d2"]); });
  world.clients.join("w1", { visible: true, focused: true });
  await vi.waitFor(() => { expect(got).toEqual(["d1", "d2", "d1"]); });
  world.clients.join("w3", { visible: true, focused: false })();
  await new Promise((r) => setTimeout(r, 20));
  expect(got).toEqual(["d1", "d2", "d1"]);
  other();
  watching.abort();
});
