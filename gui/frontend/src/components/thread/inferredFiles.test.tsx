import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { inferChoices, inferFiles, viewableFiles } from "@/api/files";
import { ThreadMarkdown } from "./Code";
import { PathPlaceContext, ThreadContext } from "./context";

const { infer, choices, probe, open } = vi.hoisted(() => ({
  infer: vi.fn<typeof inferFiles>(),
  choices: vi.fn<typeof inferChoices>(),
  probe: vi.fn<typeof viewableFiles>(),
  open: vi.fn(),
}));
vi.mock("@/api/files", () => ({ inferFiles: infer, inferChoices: choices, viewableFiles: probe }));
vi.mock("@/stores/filePanel", () => ({ openFileInPanel: open }));
vi.mock("@/components/palette/useFileFinder", () => ({
  useFinderCheckouts: (id: string) => ({
    checkouts: [{ projectId: "primary", path: "/root" }, { projectId: id, path: "/" + id }, { projectId: "mobile", path: "/mobile" }],
    names: { primary: "Web", other: "API", mobile: "Mobile" },
  }),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function reply(text: string, id = "other") {
  return (
    <ThreadContext.Provider value={{ threadId: id, cwd: "/root" }}>
      <PathPlaceContext.Provider value={{ project: "primary", base: "/root" }}>
        <ThreadMarkdown>{text}</ThreadMarkdown>
      </PathPlaceContext.Provider>
    </ThreadContext.Provider>
  );
}

it("batches only missing relative targets and opens the inferred checkout at the given line", async () => {
  probe.mockResolvedValue({ paths: ["/root/known.ts"], missing: ["/root/app.ts", "/root/ui/a.ts", "/missing.ts", "~/file.ts", "/up.ts"] });
  infer.mockResolvedValue([
    { path: "app.ts", matches: [{ project: "other", base: "/other", path: "lib/app.ts" }] },
    { path: "ui/a.ts", matches: [] },
  ]);
  const view = render(reply("known.ts and app.ts:12, ./app.ts:3 and ui/a.ts. /missing.ts ~/file.ts ../up.ts blocked.ts"));
  await waitFor(() => { expect(screen.getAllByTestId("path-chip")).toHaveLength(3); });
  expect(infer).toHaveBeenCalledExactlyOnceWith([{ projectId: "primary", path: "/root" }, { projectId: "other", path: "/other" }, { projectId: "mobile", path: "/mobile" }], ["app.ts", "ui/a.ts"]);
  fireEvent.click(screen.getAllByTestId("path-chip")[1] as HTMLElement);
  expect(open).toHaveBeenCalledWith("current", { project: "other", base: "/other", path: "/other/lib/app.ts", line: 12 });
  view.rerender(reply("app.ts:12", "different"));
  expect(screen.queryByTestId("path-chip")).toBeNull();
  await waitFor(() => { expect(infer).toHaveBeenCalledTimes(2); });
});

it("loads choices only on demand, preserving project and line without guessing", async () => {
  probe.mockResolvedValue({ paths: [], missing: ["/root/shared.ts"] });
  const matches = [
    { project: "other", base: "/other", path: "src/shared.ts" },
    { project: "mobile", base: "/mobile", path: "src/shared.ts" },
  ];
  infer.mockResolvedValue([{ path: "shared.ts", matches }]);
  choices.mockResolvedValue({ matches, next: "" });
  render(reply("See shared.ts:8"));
  const button = await screen.findByRole("button", { name: "Choose file for shared.ts:8" });
  expect(infer).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: "Enter" });
  const choice = await screen.findByText("Mobile");
  expect(infer).toHaveBeenCalledTimes(1);
  expect(choices).toHaveBeenCalledExactlyOnceWith([{ projectId: "primary", path: "/root" }, { projectId: "other", path: "/other" }, { projectId: "mobile", path: "/mobile" }], "shared.ts", "", expect.any(AbortSignal));
  fireEvent.click(choice);
  expect(open).toHaveBeenCalledWith("current", { project: "mobile", base: "/mobile", path: "/mobile/src/shared.ts", line: 8 });
});
